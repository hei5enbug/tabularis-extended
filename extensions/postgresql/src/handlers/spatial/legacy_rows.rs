//! PostGIS values in the rows of `execute_query`. Its other rows keep the
//! path in `handlers::query`, which may stream them.

use super::{catalog::Catalog, ewkb, SpatialError};
use crate::extract::extract_value_with_catalog;
use serde_json::Value;
use tokio_postgres::{Client, Row};

/// The rows with their geometry and geography values decoded, or `None` when
/// no column can hold one.
pub async fn encode(client: &Client, rows: &[Row]) -> Result<Option<Value>, SpatialError> {
    let Some(first) = rows.first() else {
        return Ok(None);
    };
    let named_spatial = first.columns().iter().any(|column| {
        ewkb::native_type(column.type_()).is_some() || ewkb::is_spatial_array(column.type_())
    });
    if !named_spatial {
        return Ok(None);
    }
    let Some(catalog) = Catalog::load(client).await? else {
        return Ok(None);
    };
    catalog.validate_columns(first.columns())?;
    rows.iter()
        .map(|row| {
            (0..row.columns().len())
                .map(|index| extract_value_with_catalog(row, index, Some(&catalog)))
                .collect::<Result<Vec<_>, _>>()
                .map(Value::Array)
        })
        .collect::<Result<Vec<_>, _>>()
        .map(|rows| Some(Value::Array(rows)))
}
