//! Checks when a message should come. The chat window of Tandra keeps the time.

use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};

use rmcp::schemars;
use serde::Deserialize;
use serde_json::{Value, json};

#[derive(Deserialize, schemars::JsonSchema)]
pub struct ScheduleMessageParams {
    /// Absolute path of the folder you are working in, as on the user's
    /// computer. A path inside a sandbox or virtual machine does not work.
    pub project_path: String,
    /// What you will be told then. You still know this conversation.
    message: String,
    /// Once, after this many minutes.
    in_minutes: Option<u32>,
    /// Once, at this local time: YYYY-MM-DDTHH:MM.
    at: Option<String>,
    /// Again and again, with this many minutes in between. At least 5.
    every_minutes: Option<u32>,
    /// Every week on these days, from 0 for Sunday to 6. Needs `time`.
    days: Option<Vec<u8>>,
    /// The local time for `days`: HH:MM.
    time: Option<String>,
}

const YEAR: u32 = 366 * 24 * 60;

impl ScheduleMessageParams {
    /// The plan as the window reads it, or what is wrong with it.
    pub fn plan(self) -> Result<Value, String> {
        let message = self.message.trim();
        if message.is_empty() {
            return Err("message must not be empty".into());
        }
        let weekly = self.days.is_some() || self.time.is_some();
        let given = [self.in_minutes.is_some(), self.at.is_some(), self.every_minutes.is_some()];
        if given.into_iter().chain([weekly]).filter(|given| *given).count() != 1 {
            return Err(
                "give exactly one of in_minutes, at, every_minutes, or days with time".into()
            );
        }
        let when = if let Some(minutes) = self.in_minutes {
            if !(1..=YEAR).contains(&minutes) {
                return Err(format!("in_minutes must be from 1 to {YEAR}"));
            }
            json!({"kind": "in", "minutes": minutes})
        } else if let Some(at) = self.at {
            let time =
                local(&at).ok_or("at must be a local time without a zone: YYYY-MM-DDTHH:MM")?;
            // The window would drop it, and the agent would never hear of that.
            if let Some(now) = now().filter(|now| time <= *now) {
                return Err(format!("that time has already passed: it is {now} here now"));
            }
            json!({"kind": "at", "time": time})
        } else if let Some(minutes) = self.every_minutes {
            if !(5..=YEAR).contains(&minutes) {
                return Err(format!("every_minutes must be at least 5 and at most {YEAR}"));
            }
            json!({"kind": "every", "minutes": minutes})
        } else {
            let (Some(mut days), Some(time)) = (self.days, self.time) else {
                return Err("days and time only work together".into());
            };
            if days.is_empty() || days.iter().any(|day| *day > 6) {
                return Err("days must be a list of numbers from 0 to 6".into());
            }
            days.sort_unstable();
            days.dedup();
            let time = clock(&time).ok_or("time must be HH:MM")?;
            json!({"kind": "weekly", "days": days, "time": time})
        };
        Ok(json!({"id": new_id(), "message": message, "when": when}))
    }
}

/// The agent has to know it at once, to be able to stop the message later.
fn new_id() -> String {
    let random = RandomState::new().build_hasher().finish();
    format!("{:08x}", random as u32)
}

/// The local time in the form of `local`, which sorts like the time itself.
/// Without a known zone, nobody can say what has passed.
fn now() -> Option<String> {
    let zone = jiff::tz::TimeZone::try_system().ok()?;
    let now = jiff::Timestamp::now().to_zoned_datetime(zone).datetime();
    Some(format!(
        "{:04}-{:02}-{:02}T{:02}:{:02}",
        now.year(),
        now.month(),
        now.day(),
        now.hour(),
        now.minute()
    ))
}

fn number(text: &str, length: usize) -> Option<u32> {
    let digits = text.len() <= length && text.bytes().all(|b| b.is_ascii_digit());
    if digits { text.parse().ok() } else { None }
}

fn clock(text: &str) -> Option<String> {
    let (hours, minutes) = text.split_once(':')?;
    let exact = minutes.len() == 2;
    let (hours, minutes) = (number(hours, 2)?, number(minutes, 2)?);
    (exact && hours < 24 && minutes < 60).then(|| format!("{hours:02}:{minutes:02}"))
}

/// Without the seconds, which nobody needs.
fn local(text: &str) -> Option<String> {
    let (date, time) = text.trim().split_once(['T', ' '])?;
    let time = match time.match_indices(':').nth(1) {
        Some((at, _)) => {
            number(&time[at + 1..], 2).filter(|seconds| *seconds < 60)?;
            &time[..at]
        }
        None => time,
    };
    let parts: Vec<_> = date.split('-').collect();
    let [year, month, day] = parts[..] else { return None };
    let (year, month, day) = (number(year, 4)?, number(month, 2)?, number(day, 2)?);
    let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let days = match month {
        2 if leap => 29,
        2 => 28,
        4 | 6 | 9 | 11 => 30,
        1..=12 => 31,
        _ => return None,
    };
    let real = year >= 2000 && (1..=days).contains(&day);
    let time = clock(time)?;
    real.then(|| format!("{year:04}-{month:02}-{day:02}T{time}"))
}
