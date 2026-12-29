use serde_json::Value;
use tokio_postgres::{Client, Row};

use super::{catalog::Catalog, ewkb::SpatialValue, transform::validate_source, SpatialError};
use crate::utils::identifiers::quote_identifier;

const MAX_POSITIONS: usize = 100_000;
const MAX_BYTES: usize = 8 * 1024 * 1024;

/// A geometry converted for display in WGS84, before longitude normalization.
pub struct Projection {
    pub valid: bool,
    pub polar: bool,
    pub geometry: Value,
    pub display: Vec<u8>,
}

struct Prepared {
    bytes: Vec<u8>,
    srid: i32,
    positions: usize,
}

fn prepare(value: &SpatialValue, source: Option<i32>) -> Result<Prepared, SpatialError> {
    if value.value.len() > 12 * 1024 * 1024 {
        return Err(SpatialError::new(
            "FEATURE_TOO_LARGE",
            "EWKB exceeds the input limit",
        ));
    }
    let (bytes, info) = value.bytes()?;
    if info.positions > MAX_POSITIONS || bytes.len() > MAX_BYTES {
        return Err(SpatialError::new(
            "FEATURE_TOO_LARGE",
            "EWKB exceeds the page limit",
        ));
    }
    Ok(Prepared {
        srid: validate_source(value, source)?,
        positions: info.positions,
        bytes,
    })
}

fn projection_sql(catalog: &Catalog, geography: bool) -> String {
    let f = |name| catalog.function(name);
    let schema = quote_identifier(&catalog.schema);
    let decoded = format!("{}(input.ewkb)", f("st_geomfromewkb"));
    let g = format!(
        "CASE WHEN {}({decoded})=0 THEN {}({decoded},input.srid) ELSE {decoded} END",
        f("st_srid"),
        f("st_setsrid")
    );
    let type_name = format!("{schema}.geography");
    let display = if geography {
        format!(
            "{}({}(({}(g))::{type_name},100000.0)::{schema}.geometry,4326)",
            f("st_transform"),
            f("st_segmentize"),
            f("st_force2d"),
        )
    } else {
        format!("{}({}(g),4326)", f("st_transform"), f("st_force2d"))
    };
    let polar = if geography {
        format!(
            "CASE WHEN {}(g) IN ('ST_Polygon','ST_MultiPolygon') THEN \
            {}(g::{type_name}) >= 255032810862044.0 OR \
            {}(g::{type_name},{}({}(0,90),4326)::{type_name}) OR \
            {}(g::{type_name},{}({}(0,-90),4326)::{type_name}) ELSE false END",
            f("st_geometrytype"),
            f("st_area"),
            f("st_intersects"),
            f("st_setsrid"),
            f("st_makepoint"),
            f("st_intersects"),
            f("st_setsrid"),
            f("st_makepoint")
        )
    } else {
        "false".into()
    };
    format!(
        "WITH input AS (SELECT * FROM unnest($1::bytea[],$2::integer[]) \
        WITH ORDINALITY AS input(ewkb,srid,ordinal)), \
        original AS (SELECT ordinal,{g} AS g FROM input), display AS \
        (SELECT ordinal,{}({display}) AS d,{}(g) AS valid,{polar} AS polar FROM original), oriented AS \
        (SELECT ordinal,CASE WHEN {}(d) IN ('ST_Polygon','ST_MultiPolygon') THEN {}(d) ELSE d END AS d,valid,polar FROM display) \
        SELECT valid,polar,{}(d,15,0)::jsonb,{}(d) FROM oriented ORDER BY ordinal",
        f("st_force2d"),
        f("st_isvalid"),
        f("st_geometrytype"),
        f("st_forcepolygonccw"),
        f("st_asgeojson"),
        f("st_asewkb")
    )
}

async fn query(
    client: &Client,
    catalog: &Catalog,
    geography: bool,
    values: &[Prepared],
) -> Result<Vec<Projection>, SpatialError> {
    let bytes: Vec<&[u8]> = values.iter().map(|value| value.bytes.as_slice()).collect();
    let srids: Vec<i32> = values.iter().map(|value| value.srid).collect();
    let rows = client
        .query(&projection_sql(catalog, geography), &[&bytes, &srids])
        .await
        .map_err(SpatialError::database)?;
    Ok(rows.iter().map(from_row).collect())
}

fn from_row(row: &Row) -> Projection {
    Projection {
        valid: row.get(0),
        polar: row.get(1),
        geometry: row.get(2),
        display: row.get(3),
    }
}

fn is_geography(value: &SpatialValue) -> bool {
    value.native_type == "geography"
}

pub async fn project(
    client: &Client,
    catalog: &Catalog,
    value: &SpatialValue,
    source: Option<i32>,
) -> Result<Projection, SpatialError> {
    let prepared = [prepare(value, source)?];
    query(client, catalog, is_geography(value), &prepared)
        .await?
        .pop()
        .ok_or_else(|| SpatialError::geometry("PostGIS returned no geometry"))
}

/// Projects many values with one statement per native type. A `None` entry was not
/// projected here, so its caller projects that value alone and reports its own error.
pub async fn project_batch(
    client: &Client,
    catalog: &Catalog,
    values: &[Option<&SpatialValue>],
    source: Option<i32>,
) -> Result<Vec<Option<Projection>>, SpatialError> {
    let mut projections: Vec<Option<Projection>> = values.iter().map(|_| None).collect();
    for geography in [false, true] {
        let (indices, prepared) = batch_of(values, source, geography);
        if prepared.len() < 2 {
            continue;
        }
        client
            .batch_execute("SAVEPOINT spatial_projection")
            .await
            .map_err(SpatialError::database)?;
        let end = match query(client, catalog, geography, &prepared).await {
            Ok(found) => {
                for (index, projection) in indices.into_iter().zip(found) {
                    projections[index] = Some(projection);
                }
                "RELEASE SAVEPOINT spatial_projection"
            }
            Err(error) if error.code == "INVALID_GEOMETRY" => {
                "ROLLBACK TO SAVEPOINT spatial_projection; RELEASE SAVEPOINT spatial_projection"
            }
            Err(error) => return Err(error),
        };
        client
            .batch_execute(end)
            .await
            .map_err(SpatialError::database)?;
    }
    Ok(projections)
}

fn batch_of(
    values: &[Option<&SpatialValue>],
    source: Option<i32>,
    geography: bool,
) -> (Vec<usize>, Vec<Prepared>) {
    let mut indices = Vec::new();
    let mut batch = Vec::new();
    let mut positions = 0usize;
    let mut bytes = 0usize;
    for (index, value) in values.iter().enumerate() {
        let Some(value) = value.filter(|value| is_geography(value) == geography) else {
            continue;
        };
        let Ok(prepared) = prepare(value, source) else {
            continue;
        };
        positions += prepared.positions;
        bytes += prepared.bytes.len();
        if positions > MAX_POSITIONS || bytes > MAX_BYTES {
            break;
        }
        indices.push(index);
        batch.push(prepared);
    }
    (indices, batch)
}
