//! What the window asks about MCP servers and skills, and the answers.

use std::path::PathBuf;

use serde::Deserialize;
use serde_json::{Value, json};

use crate::servers::{self, Change, Error, Places, Result};
use crate::skills::{self, Install, Place};

#[derive(Debug, Deserialize)]
#[serde(tag = "do", rename_all = "snake_case")]
pub enum Request {
    List,
    Plan { change: Change },
    Apply { change: Change, digest: String },
    SkillFetch { source: String },
    SkillOpen { folder: PathBuf },
    SkillInstall(Install),
    SkillTurn { place: Place, id: String, on: bool },
    SkillRead { place: Place, id: String },
    SkillWrite { place: Place, id: String, text: String, hash: String },
    SkillCompare { place: Place, id: String },
    SkillRemove { place: Place, id: String },
    SkillForget { place: Place, id: String },
}

fn json_of(value: impl serde::Serialize) -> Result<Value> {
    serde_json::to_value(value).map_err(|e| Error::Io(e.to_string()))
}

pub fn answer(places: &Places, request: Request) -> Result<Value> {
    let nothing = |()| Value::Null;
    match request {
        Request::List => {
            let (servers, problems) = servers::list(places);
            let (skills, extras) = (skills::list(places), skills::extras(places));
            Ok(json!({
                "servers": json_of(servers)?,
                "problems": json_of(problems)?,
                "skills": json_of(skills)?,
                "extras": json_of(extras)?,
            }))
        }
        Request::Plan { change } => json_of(servers::plan(places, &change)?),
        Request::Apply { change, digest } => servers::apply(places, &change, &digest).map(nothing),
        Request::SkillFetch { source } => json_of(skills::fetch(places, &source)?),
        Request::SkillOpen { folder } => json_of(skills::open(&folder)?),
        Request::SkillInstall(what) => skills::install(places, &what).map(nothing),
        Request::SkillTurn { place, id, on } => skills::set_on(places, place, &id, on).map(nothing),
        Request::SkillRead { place, id } => json_of(skills::read(places, place, &id)?),
        Request::SkillWrite { place, id, text, hash } => {
            skills::write(places, place, &id, &text, &hash).map(nothing)
        }
        Request::SkillCompare { place, id } => json_of(skills::compare(places, place, &id)?),
        Request::SkillRemove { place, id } => {
            Ok(json!({ "trash": skills::remove(places, place, &id)? }))
        }
        Request::SkillForget { place, id } => skills::forget(places, place, &id).map(nothing),
    }
}
