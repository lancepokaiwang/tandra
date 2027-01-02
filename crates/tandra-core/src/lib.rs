//! Shared records for Tandra: projects, tasks, handoffs and decisions.

mod activity;
mod db;
mod dispatch;
mod link;
mod memory;
mod path;
mod project;
mod record;
mod task;
mod work;

pub use activity::{Activity, ActivityKind};
pub use db::{Error, Result, Store, check_database, default_data_dir};
pub use dispatch::{
    Claimed, Dispatch, DispatchKind, DispatchStatus, NewDispatch, Progress, Review,
};
pub use link::{DispatchLink, LinkParent};
pub use memory::{
    Checkpoint, ContextNote, Match, NewCheckpoint, NewNote, Note, RecordKind, excerpt,
};
pub use path::normalize_path;
pub use project::Project;
pub use record::{
    BriefDispatch, Context, ContextTask, Decision, HandedOver, Handoff, ListedTask, NewHandoff,
    RecordRef, TaskDetails, TaskHistory, TaskWithHandoff,
};
pub use task::{
    Agent, BriefTask, CheckItem, NewTask, Pause, Status, Task, TaskEvent, TaskPatch, Updated,
};
pub use work::Work;
