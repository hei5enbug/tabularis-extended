use serde::Deserialize;
use serde_json::{json, Value};
use tokio_postgres::Client;

use super::{
    catalog::Catalog,
    ewkb::SpatialValue,
    projection::{project, project_batch, Projection},
    types::positions,
    SpatialError,
};

#[derive(Clone, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct TransformInput {
    pub values: Vec<Option<SpatialValue>>,
    pub source_srid: Option<i32>,
    #[serde(default)]
    pub longitude_mode: LongitudeMode,
    #[serde(default)]
    pub skip_invalid: bool,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, serde::Serialize, PartialEq)]
#[serde(rename_all = "snake_case")]
pub enum LongitudeMode {
    #[default]
    Preserve,
    Shortest,
}

pub fn validate_source(value: &SpatialValue, source: Option<i32>) -> Result<i32, SpatialError> {
    if source.is_some_and(|s| !(1..=999_999).contains(&s)) {
        return Err(SpatialError::argument(
            "source_srid must be between 1 and 999999",
        ));
    }
    let (_, info) = value.bytes()?;
    if !info.supported {
        return Err(SpatialError::unsupported(
            "Curves, TIN and polyhedral surfaces cannot be displayed",
        ));
    }
    if info.invalid_xy {
        return Err(SpatialError::geometry(
            "Non-finite XY coordinates cannot be displayed",
        ));
    }
    if let Some(srid) = info.srid {
        if source.is_some_and(|source| source != srid) {
            return Err(SpatialError::argument(
                "source_srid conflicts with the original SRID",
            ));
        }
        Ok(srid)
    } else {
        source.ok_or_else(|| {
            SpatialError::new("SRID_REQUIRED", "An explicit source_srid is required")
        })
    }
}

pub async fn transform_values(
    client: &Client,
    catalog: &Catalog,
    input: &TransformInput,
) -> Result<Value, SpatialError> {
    if input.values.len() > 128 {
        return Err(SpatialError::argument(
            "Transform batches cannot exceed 128 values",
        ));
    }
    let borrowed: Vec<_> = input.values.iter().map(Option::as_ref).collect();
    let projections = project_batch(client, catalog, &borrowed, input.source_srid).await?;
    let mut geometries = Vec::with_capacity(input.values.len());
    let mut errors = Vec::new();
    let mut warnings = Vec::new();
    let mut bytes = 0usize;
    let mut coordinates = 0usize;
    for (index, (value, projection)) in input.values.iter().zip(projections).enumerate() {
        let guarded = input.skip_invalid
            && value.as_ref().is_some_and(|value| {
                needs_database(value, projection.as_ref(), input.longitude_mode)
            });
        if guarded {
            client
                .batch_execute("SAVEPOINT spatial_transform")
                .await
                .map_err(SpatialError::database)?;
        }
        let result = match value {
            None => Ok(Value::Null),
            Some(value) => {
                transform_one(
                    client,
                    catalog,
                    value,
                    input.source_srid,
                    input.longitude_mode,
                    projection,
                )
                .await
            }
        };
        let result = result.and_then(|geometry| {
            let n = positions(&geometry)?;
            let size = serde_json::to_vec(&geometry)
                .map_err(|_| SpatialError::geometry("Cannot encode GeoJSON"))?
                .len();
            if n > 100_000 || size > 8 * 1024 * 1024 {
                return Err(SpatialError::new(
                    "FEATURE_TOO_LARGE",
                    "A geometry exceeds the page limit",
                ));
            }
            if coordinates + n > 100_000 || bytes + size > 8 * 1024 * 1024 {
                return Err(SpatialError::new(
                    "RESOURCE_LIMIT",
                    "Transform batch exceeds the page limit",
                ));
            }
            coordinates += n;
            bytes += size;
            Ok(geometry)
        });
        match result {
            Ok(geometry) => {
                if guarded {
                    client
                        .batch_execute("RELEASE SAVEPOINT spatial_transform")
                        .await
                        .map_err(SpatialError::database)?;
                }
                if value.as_ref().is_some_and(|value| value.dimensions != "XY")
                    && !warnings.contains(&"DIMENSIONS_REDUCED_TO_XY")
                {
                    warnings.push("DIMENSIONS_REDUCED_TO_XY");
                }
                geometries.push(geometry);
            }
            Err(error)
                if input.skip_invalid
                    && matches!(
                        error.code.as_str(),
                        "UNSUPPORTED_TYPE" | "INVALID_GEOMETRY" | "FEATURE_TOO_LARGE"
                    ) =>
            {
                if guarded {
                    client
                        .batch_execute(
                            "ROLLBACK TO SAVEPOINT spatial_transform; RELEASE SAVEPOINT spatial_transform",
                        )
                        .await
                        .map_err(SpatialError::database)?;
                }
                errors
                    .push(json!({ "index": index, "code": error.code, "message": error.message }));
                geometries.push(Value::Null);
            }
            Err(error) => return Err(error),
        }
    }
    let result = json!({ "geometries": geometries,"feature_errors": errors,"warnings": warnings,
        "limits": { "truncated": !errors.is_empty(), "reasons": if errors.is_empty() { vec![] } else { vec!["SKIPPED_FEATURES"] } } });
    if serde_json::to_vec(&result)
        .map_err(|_| SpatialError::geometry("Cannot encode transform result"))?
        .len()
        > 8 * 1024 * 1024
    {
        return Err(SpatialError::new(
            "RESOURCE_LIMIT",
            "Transform result exceeds the byte limit",
        ));
    }
    Ok(result)
}

pub fn needs_database(
    value: &SpatialValue,
    projection: Option<&Projection>,
    mode: LongitudeMode,
) -> bool {
    projection.is_none_or(|projection| needs_normalization(value, &projection.geometry, mode))
}

fn needs_normalization(value: &SpatialValue, geometry: &Value, mode: LongitudeMode) -> bool {
    (value.native_type == "geography" || mode == LongitudeMode::Shortest)
        && !is_point_in_range(geometry)
}

fn is_point_in_range(geometry: &Value) -> bool {
    geometry["type"] == "Point"
        && geometry["coordinates"][0]
            .as_f64()
            .is_some_and(|longitude| longitude.abs() < 180.0)
}

pub async fn transform_one(
    client: &Client,
    catalog: &Catalog,
    value: &SpatialValue,
    source: Option<i32>,
    mode: LongitudeMode,
    projection: Option<Projection>,
) -> Result<Value, SpatialError> {
    let projection = match projection {
        Some(projection) => projection,
        None => project(client, catalog, value, source).await?,
    };
    if projection.polar {
        return Err(SpatialError::unsupported(
            "Hemisphere and polar geography polygons cannot be displayed",
        ));
    }
    if !projection.valid {
        return Err(SpatialError::geometry(
            "Invalid geometry; no automatic repair was applied",
        ));
    }
    let mut geometry = projection.geometry;
    orient_polygons(&mut geometry);
    if !needs_normalization(value, &geometry, mode) {
        return Ok(geometry);
    }
    let f = |name| catalog.function(name);
    let display_bytes = projection.display;
    let sql = format!(
        "SELECT ({}({}($1::bytea))).geom AS g",
        f("st_dump"),
        f("st_geomfromewkb")
    );
    let components = client
        .query(&sql, &[&display_bytes])
        .await
        .map_err(SpatialError::database)?;
    let mut transformed = Vec::new();
    for component in components {
        let raw = crate::extract::extract_value_checked(&component, 0)?;
        let component: SpatialValue = serde_json::from_value(raw)
            .map_err(|_| SpatialError::geometry("Invalid display component"))?;
        let (component_bytes, _) = component.bytes()?;
        let json_sql = format!(
            "SELECT {}({}($1::bytea),15,0)::jsonb",
            f("st_asgeojson"),
            f("st_geomfromewkb")
        );
        let component_json: Value = client
            .query_one(&json_sql, &[&component_bytes])
            .await
            .map_err(SpatialError::database)?
            .get(0);
        let (dateline, greenwich) = component_edges(&component_json);
        if dateline && greenwich {
            return Err(SpatialError::unsupported(
                "A connected component requires ambiguous Greenwich/dateline normalization",
            ));
        }
        let shifted = if dateline {
            format!("{}(g)", f("st_shiftlongitude"))
        } else {
            "g".into()
        };
        let sql = format!(
            "SELECT {}({}({shifted},180,-360),15,0)::jsonb \
            FROM (SELECT {}($1::bytea) AS g) component",
            f("st_asgeojson"),
            f("st_wrapx"),
            f("st_geomfromewkb")
        );
        let mut normalized: Value = client
            .query_one(&sql, &[&component_bytes])
            .await
            .map_err(SpatialError::database)?
            .get(0);
        orient_polygons(&mut normalized);
        transformed.push(normalized);
    }
    if transformed.len() == 1 {
        Ok(transformed.remove(0))
    } else if transformed.is_empty() {
        Ok(geometry)
    } else {
        Ok(json!({ "type": "GeometryCollection", "geometries": transformed }))
    }
}

fn orient_polygons(geometry: &mut Value) {
    fn polygon(value: &mut Value) {
        let Some(rings) = value.as_array_mut() else {
            return;
        };
        for (index, ring) in rings.iter_mut().enumerate() {
            let Some(points) = ring.as_array_mut() else {
                continue;
            };
            let area = points
                .windows(2)
                .map(|edge| {
                    let a = &edge[0];
                    let b = &edge[1];
                    a[0].as_f64().unwrap_or(0.0) * b[1].as_f64().unwrap_or(0.0)
                        - b[0].as_f64().unwrap_or(0.0) * a[1].as_f64().unwrap_or(0.0)
                })
                .sum::<f64>();
            if (index == 0 && area < 0.0) || (index > 0 && area > 0.0) {
                points.reverse();
            }
        }
    }
    match geometry["type"].as_str() {
        Some("Polygon") => polygon(&mut geometry["coordinates"]),
        Some("MultiPolygon") => {
            if let Some(polygons) = geometry["coordinates"].as_array_mut() {
                for value in polygons {
                    polygon(value);
                }
            }
        }
        Some("GeometryCollection") => {
            if let Some(geometries) = geometry["geometries"].as_array_mut() {
                for geometry in geometries {
                    orient_polygons(geometry);
                }
            }
        }
        _ => {}
    }
}

fn component_edges(geometry: &Value) -> (bool, bool) {
    fn visit(value: &Value, flags: &mut (bool, bool)) {
        let Some(values) = value.as_array() else {
            return;
        };
        if values.first().is_some_and(|v| {
            v.as_array()
                .is_some_and(|p| p.first().is_some_and(Value::is_number))
        }) {
            for edge in values.windows(2) {
                let a = edge[0][0].as_f64().unwrap_or(0.0);
                let b = edge[1][0].as_f64().unwrap_or(0.0);
                if (a - b).abs() > 180.0 {
                    flags.0 = true;
                } else if a * b < 0.0 {
                    flags.1 = true;
                }
            }
        } else {
            for value in values {
                visit(value, flags);
            }
        }
    }
    let mut flags = (false, false);
    visit(&geometry["coordinates"], &mut flags);
    flags
}
