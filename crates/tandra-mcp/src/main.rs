//! MCP server over stdio. Each agent starts its own process; all of them share
//! one database. stdout carries protocol messages only, so errors go to stderr.

mod tools;

use rmcp::{ServiceExt, transport::stdio};
use tandra_core::{Store, default_data_dir};

#[tokio::main(flavor = "current_thread")]
async fn main() -> Result<(), Box<dyn std::error::Error>> {
    let store = Store::open(&default_data_dir()?)?;
    tools::Tandra::new(store).serve(stdio()).await?.waiting().await?;
    Ok(())
}
