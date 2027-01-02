use std::io::Write;
use std::path::{Component, Path, PathBuf};
use std::process::ExitCode;

use clap::builder::{PossibleValuesParser, TypedValueParser};
use clap::{ArgGroup, Args, CommandFactory, FromArgMatches, Parser, Subcommand};
use tandra_cli::i18n::{Lang, Msg, detect_lang, t};
use tandra_cli::servers::Places;
use tandra_cli::setup::{
    SetupError, apply, describe, digest, plan_missing, plan_setup, preview, reformats,
};
use tandra_core::{Context, Error, Project, Status, Store, Task, TaskDetails, TaskPatch};

#[derive(Parser)]
#[command(name = "tandra", version)]
struct Cli {
    #[arg(long, global = true)]
    lang: Option<String>,
    #[command(subcommand)]
    command: Command,
}

#[derive(Subcommand)]
enum Command {
    #[command(subcommand)]
    Project(ProjectCommand),
    Context {
        path: Option<PathBuf>,
    },
    #[command(subcommand)]
    Task(TaskCommand),
    Setup(SetupArgs),
    /// For the window: a request in JSON comes in, and the answer goes out.
    #[command(hide = true)]
    Extensions,
}

#[derive(Subcommand)]
enum ProjectCommand {
    Add {
        path: PathBuf,
        #[arg(long)]
        name: Option<String>,
    },
    List,
}

#[derive(Subcommand)]
enum TaskCommand {
    Add {
        title: String,
        #[arg(long, default_value = "", hide_default_value = true)]
        desc: String,
    },
    List {
        #[arg(long)]
        all: bool,
    },
    Update(UpdateArgs),
    Show {
        id: i64,
    },
}

#[derive(Args)]
#[command(group(ArgGroup::new("change").required(true).multiple(true).args(["status", "title", "desc"])))]
struct UpdateArgs {
    id: i64,
    #[arg(long, value_parser = status_parser())]
    status: Option<Status>,
    #[arg(long)]
    title: Option<String>,
    #[arg(long)]
    desc: Option<String>,
}

/// The hidden ones are for the window, which shows the changes itself.
#[derive(Args)]
struct SetupArgs {
    project: Option<PathBuf>,
    /// Prints the plan. Without a project, only the settings of the agents.
    #[arg(long, hide = true, conflicts_with = "apply")]
    json: bool,
    /// Writes the plan if it is still the one with this digest.
    #[arg(long, hide = true)]
    apply: Option<String>,
    /// Where `tandra-mcp` is, if it is not next to this program.
    #[arg(long, hide = true)]
    server: Option<PathBuf>,
}

fn status_parser() -> impl TypedValueParser<Value = Status> {
    PossibleValuesParser::new(Status::ALL.iter().map(|s| s.as_str()))
        .try_map(|s| s.parse::<Status>())
}

/// Adds help text at run time, because it depends on the language.
fn localized_command(lang: Lang) -> clap::Command {
    let h = |msg| t(lang, msg);
    Cli::command()
        .about(h(Msg::HelpApp))
        .mut_arg("lang", |a| a.help(h(Msg::HelpLang)))
        .mut_subcommand("project", |c| {
            c.about(h(Msg::HelpProject))
                .mut_subcommand("add", |c| {
                    c.about(h(Msg::HelpProjectAdd))
                        .mut_arg("path", |a| a.help(h(Msg::HelpProjectPath)))
                        .mut_arg("name", |a| a.help(h(Msg::HelpProjectName)))
                })
                .mut_subcommand("list", |c| c.about(h(Msg::HelpProjectList)))
        })
        .mut_subcommand("context", |c| {
            c.about(h(Msg::HelpContext)).mut_arg("path", |a| a.help(h(Msg::HelpContextPath)))
        })
        .mut_subcommand("setup", |c| {
            c.about(h(Msg::HelpSetup)).mut_arg("project", |a| a.help(h(Msg::HelpSetupProject)))
        })
        .mut_subcommand("task", |c| {
            c.about(h(Msg::HelpTask))
                .mut_subcommand("add", |c| {
                    c.about(h(Msg::HelpTaskAdd))
                        .mut_arg("title", |a| a.help(h(Msg::HelpTaskTitle)))
                        .mut_arg("desc", |a| a.help(h(Msg::HelpTaskDesc)))
                })
                .mut_subcommand("list", |c| {
                    c.about(h(Msg::HelpTaskList)).mut_arg("all", |a| a.help(h(Msg::HelpTaskAll)))
                })
                .mut_subcommand("show", |c| {
                    c.about(h(Msg::HelpTaskShow)).mut_arg("id", |a| a.help(h(Msg::HelpTaskId)))
                })
                .mut_subcommand("update", |c| {
                    c.about(h(Msg::HelpTaskUpdate))
                        .mut_arg("id", |a| a.help(h(Msg::HelpTaskId)))
                        .mut_arg("status", |a| a.help(h(Msg::HelpTaskStatus)))
                        .mut_arg("title", |a| a.help(h(Msg::HelpTaskTitle)))
                        .mut_arg("desc", |a| a.help(h(Msg::HelpTaskDesc)))
                })
        })
}

/// Reads `--lang` before the real parse, since help text already needs it.
fn lang_flag(args: &[String]) -> Option<&str> {
    let i = args.iter().position(|a| a == "--lang" || a.starts_with("--lang="))?;
    args[i].strip_prefix("--lang=").or_else(|| args.get(i + 1).map(String::as_str))
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args_os().map(|a| a.to_string_lossy().into_owned()).collect();
    let env = std::env::var("TANDRA_LANG").ok();
    let lang = detect_lang(lang_flag(&args), env.as_deref(), sys_locale::get_locale().as_deref());
    let matches = localized_command(lang).get_matches();
    let cli = Cli::from_arg_matches(&matches).unwrap_or_else(|e| e.exit());
    match run(cli.command, lang) {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}

fn open_store(lang: Lang) -> Result<Store, Error> {
    let (store, copied) = Store::open_default()?;
    if let Some(old) = copied {
        eprintln!("{}", t(lang, Msg::RecordsCopied(&old)));
    }
    Ok(store)
}

/// Errors come back already translated.
fn run(command: Command, lang: Lang) -> Result<(), String> {
    let failed = |e: Error| t(lang, Msg::Failed(&e));
    if matches!(command, Command::Extensions) {
        return extensions();
    }
    if let Command::Setup(args) = &command {
        return if args.json || args.apply.is_some() {
            quiet_setup(args, lang)
        } else {
            setup(args, lang)
        };
    }
    let store = open_store(lang).map_err(failed)?;
    let resolve = |path: &Path| -> Result<Project, Error> {
        store.resolve_project(&absolute(path)?.to_string_lossy())
    };
    let here = || resolve(Path::new("."));
    match command {
        Command::Setup(_) | Command::Extensions => unreachable!("handled above"),
        Command::Project(ProjectCommand::Add { path, name }) => {
            let path = absolute(&path).map_err(failed)?;
            let shown = path.to_string_lossy();
            if !path.is_dir() {
                return Err(t(lang, Msg::FolderNotFound(&shown)));
            }
            let name = name
                .or_else(|| path.file_name().map(|n| n.to_string_lossy().into_owned()))
                .ok_or_else(|| t(lang, Msg::NameNeeded))?;
            let p = store.add_project(&name, &shown).map_err(failed)?;
            println!("{}", t(lang, Msg::ProjectAdded { name: &p.name, path: &p.path }));
        }
        Command::Project(ProjectCommand::List) => {
            let projects = store.list_projects().map_err(failed)?;
            if projects.is_empty() {
                println!("{}", t(lang, Msg::NoProjects));
            }
            for p in projects {
                println!("{}  {}", p.name, p.path);
            }
        }
        Command::Context { path } => {
            let project = resolve(path.as_deref().unwrap_or(Path::new("."))).map_err(failed)?;
            print_context(&store.context(project.id).map_err(failed)?, lang);
        }
        Command::Task(TaskCommand::Add { title, desc }) => {
            let task = here()
                .and_then(|p| store.create_task(p.id, &title, &desc, None))
                .map_err(failed)?;
            println!("{}", t(lang, Msg::TaskAdded(task.id)));
        }
        Command::Task(TaskCommand::List { all }) => {
            let tasks = here().and_then(|p| store.list_tasks(p.id, all)).map_err(failed)?;
            if tasks.is_empty() {
                println!("{}", t(lang, Msg::NoTasks));
            }
            for task in &tasks {
                println!("{}", task_line(task, lang));
            }
        }
        Command::Task(TaskCommand::Show { id }) => {
            let details = here().and_then(|p| store.task_details(p.id, id)).map_err(failed)?;
            print_task(&details, lang);
        }
        Command::Task(TaskCommand::Update(UpdateArgs { id, status, title, desc })) => {
            let patch = TaskPatch { title, description: desc, status, ..Default::default() };
            let task = here().and_then(|p| store.update_task(p.id, id, patch)).map_err(failed)?;
            println!("{}", t(lang, Msg::TaskUpdated(task.id)));
        }
    }
    Ok(())
}

/// Errors are a code, which the window translates, and the details.
fn extensions() -> Result<(), String> {
    let failed = |code: &str, detail: String| {
        serde_json::json!({ "code": code, "detail": detail }).to_string()
    };
    let io = |e: &dyn std::fmt::Display| failed("io", e.to_string());
    let request = serde_json::from_reader(std::io::stdin().lock()).map_err(|e| io(&e))?;
    let home = std::env::home_dir().ok_or_else(|| failed("io", "no home folder".into()))?;
    let data = tandra_core::default_data_dir().map_err(|e| io(&e))?;
    let answer = tandra_cli::extensions::answer(&Places { home, data }, request)
        .map_err(|e| failed(e.code(), e.to_string()))?;
    println!("{answer}");
    Ok(())
}

fn project_folder(project: &Path, lang: Lang) -> Result<PathBuf, String> {
    let project = absolute(project).map_err(|e| t(lang, Msg::Failed(&e)))?;
    if !project.is_dir() {
        return Err(t(lang, Msg::FolderNotFound(&project.to_string_lossy())));
    }
    Ok(project)
}

/// The home folder, and the server that the agents have to start.
fn setup_places(args: &SetupArgs, lang: Lang) -> Result<(PathBuf, PathBuf), String> {
    let home = std::env::home_dir().ok_or_else(|| t(lang, Msg::SetupNoHome))?;
    let server = match &args.server {
        Some(server) => server.clone(),
        None => std::env::current_exe()
            .map_err(|e| t(lang, Msg::Failed(&e.into())))?
            .with_file_name(format!("tandra-mcp{}", std::env::consts::EXE_SUFFIX)),
    };
    if !server.is_file() {
        return Err(t(lang, Msg::SetupNoServer(&server)));
    }
    Ok((home, server))
}

/// Asks nothing: the window has shown the plan, and the user has agreed there.
fn quiet_setup(args: &SetupArgs, lang: Lang) -> Result<(), String> {
    let project = args.project.as_deref().map(|p| project_folder(p, lang)).transpose()?;
    let (home, server) = setup_places(args, lang)?;
    let failed = |e| t(lang, Msg::SetupFailed(&e));
    let changes = plan_missing(&home, project.as_deref(), &server).map_err(failed)?;
    let Some(shown) = &args.apply else {
        println!("{}", describe(&home, &server, &changes));
        return Ok(());
    };
    if *shown != digest(&changes) {
        let path = changes.into_iter().next().map(|c| c.path).unwrap_or(home);
        return Err(failed(SetupError::ChangedSincePreview { path }));
    }
    apply(&changes).map_err(failed)
}

/// Shows every change and writes only after a `y`.
fn setup(args: &SetupArgs, lang: Lang) -> Result<(), String> {
    let project = project_folder(args.project.as_deref().unwrap_or(Path::new(".")), lang)?;
    let (home, server) = setup_places(args, lang)?;
    for name in ["CLAUDE_CONFIG_DIR", "CODEX_HOME"] {
        if std::env::var_os(name).is_some_and(|v| !v.is_empty()) {
            eprintln!("{}", t(lang, Msg::SetupEnvIgnored(name)));
        }
    }
    let registered =
        open_store(lang).and_then(|store| store.resolve_project(&project.to_string_lossy()));
    let registered = match registered {
        Ok(registered) => Some(registered),
        Err(Error::UnknownProject(_)) => {
            eprintln!("{}", t(lang, Msg::SetupUnregistered(&project)));
            None
        }
        Err(e) => return Err(t(lang, Msg::Failed(&e))),
    };
    let failed = |e| t(lang, Msg::SetupFailed(&e));
    let changes = plan_setup(&home, project.as_path(), &server).map_err(failed)?;
    if changes.is_empty() {
        println!("{}", t(lang, Msg::SetupNothing));
        return Ok(());
    }
    for c in &changes {
        println!("{}", t(lang, Msg::SetupChange { path: &c.path, is_new: c.before.is_none() }));
        println!("{}", preview(c));
        if reformats(c) {
            println!("{}\n", t(lang, Msg::SetupReformat));
        }
    }
    // The records may be of a folder above, but the instructions go into this one.
    let instructions: Vec<_> = changes
        .iter()
        .filter(|c| c.path.parent() == Some(project.as_path()))
        // In the home folder, settings are next to them.
        .filter(|c| c.path.extension().is_some_and(|e| e == "md"))
        .collect();
    if let Some(registered) = registered.filter(|_| !instructions.is_empty()) {
        println!("{}", t(lang, Msg::SetupProject(&registered.path)));
        for c in &instructions {
            println!("{}", t(lang, Msg::SetupInstructions(&c.path)));
        }
        if args.project.is_none() && are_different(Path::new(&registered.path), &project) {
            println!("{}", t(lang, Msg::SetupOtherFolder));
        }
        println!();
    }
    print!("{}", t(lang, Msg::SetupConfirm));
    let mut answer = String::new();
    std::io::stdout()
        .flush()
        .and_then(|()| std::io::stdin().read_line(&mut answer))
        .map_err(|e| t(lang, Msg::Failed(&e.into())))?;
    if !answer.trim().eq_ignore_ascii_case("y") {
        println!("{}", t(lang, Msg::SetupCancelled));
        return Ok(());
    }
    apply(&changes).map_err(failed)?;
    println!("{}", t(lang, Msg::SetupDone));
    Ok(())
}

/// Only if that is certain: one folder can be spelled in many ways.
fn are_different(a: &Path, b: &Path) -> bool {
    matches!((a.canonicalize(), b.canonicalize()), (Ok(a), Ok(b)) if a != b)
}

/// Makes a path absolute and removes `..`, which `std::path::absolute` keeps
/// on Unix. Symbolic links stay as they are.
fn absolute(path: &Path) -> Result<PathBuf, Error> {
    let mut out = PathBuf::new();
    for part in std::path::absolute(path)?.components() {
        if part == Component::ParentDir {
            out.pop();
        } else {
            out.push(part);
        }
    }
    Ok(out)
}

fn task_line(task: &Task, lang: Lang) -> String {
    let status = t(lang, Msg::StatusName(task.status));
    let assignee = task.assignee.map(|a| format!("  @{}", a.as_str())).unwrap_or_default();
    let paused = match task.paused {
        Some(_) => format!(" [{}]", t(lang, Msg::PausedMark { by_user: task.paused_by_user })),
        None => String::new(),
    };
    format!("#{} [{status}]{paused} {}{assignee}", task.id, visible(&task.title, false))
}

/// Writes control characters and marks of the direction out, so that a text
/// cannot add a line to a list or change how the terminal shows it. With `lines`, line breaks and tabs stay.
fn visible(text: &str, lines: bool) -> String {
    let mut out = String::with_capacity(text.len());
    for c in text.chars() {
        let hidden = c.is_control()
            || matches!(c, '\u{61c}' | '\u{200e}' | '\u{200f}' | '\u{202a}'..='\u{202e}' | '\u{2066}'..='\u{2069}');
        if hidden && !(lines && matches!(c, '\n' | '\t')) {
            out.extend(c.escape_default());
        } else {
            out.push(c);
        }
    }
    out
}

/// The latest handoff and progress are enough here: the window has them all.
fn print_task(d: &TaskDetails, lang: Lang) {
    let task = &d.task;
    let heading = |msg| println!("\n{}", t(lang, msg));
    let nothing = || println!("  {}", t(lang, Msg::Nothing));
    let text = |text: &str| println!("  {}", indent_by(text, 2));
    println!("{}", task_line(task, lang));
    if let Some(reason) = &task.paused {
        heading(Msg::HeadingPaused);
        text(reason);
    }
    heading(Msg::HeadingDescription);
    if task.description.trim().is_empty() {
        nothing()
    } else {
        text(&task.description)
    }
    let items = &task.checklist;
    let done = items.iter().filter(|item| item.done).count();
    heading(Msg::HeadingChecklist { done, all: items.len() });
    if items.is_empty() {
        nothing();
    }
    for item in items {
        println!("  [{}] {}", if item.done { 'x' } else { ' ' }, visible(&item.text, false));
    }
    let part = |msg: Msg| println!("    {}", indent(&t(lang, msg)));
    heading(Msg::HeadingHandoff);
    let handoff = d.handoffs.first();
    if let Some(h) = handoff {
        let to = h.to.map(|a| format!(" -> {}", a.as_str())).unwrap_or_default();
        println!("  handoff:{}  {}{to}  {}", h.id, h.from.as_str(), h.at);
        part(Msg::HandoffDone(&h.done));
        part(Msg::HandoffNext(&h.next));
    } else {
        nothing();
    }
    heading(Msg::HeadingProgress);
    if let Some(p) = d.progress.first() {
        let old = handoff.is_some_and(|h| h.at >= p.at);
        let old = if old { format!("  {}", t(lang, Msg::ProgressOld)) } else { String::new() };
        println!("  progress:{}  {}  {}{old}", p.id, p.from.as_str(), p.at);
        part(Msg::HandoffDone(&p.done));
        part(Msg::HandoffNext(&p.next));
        if !p.files.is_empty() {
            part(Msg::ProgressFiles(&p.files.join(", ")));
        }
    } else {
        nothing();
    }
}

fn print_context(c: &Context, lang: Lang) {
    let heading = |msg, empty: bool| {
        println!("\n{}", t(lang, msg));
        if empty {
            println!("  {}", t(lang, Msg::Nothing));
        }
    };
    println!("{}  {}", c.project.name, c.project.path);
    heading(Msg::HeadingTasks, c.tasks.is_empty());
    for task in &c.tasks {
        println!("  {}", task_line(task, lang));
        if !task.description.is_empty() {
            println!("    {}", indent(&task.description));
        }
    }
    heading(Msg::HeadingHandoffs, c.handoffs.is_empty());
    for h in &c.handoffs {
        let to = h.to.map(|a| format!(" -> {}", a.as_str())).unwrap_or_default();
        println!("  #{} {}{to}  {}", h.task_id, h.from.as_str(), h.at);
        println!("    {}", indent(&t(lang, Msg::HandoffDone(&h.done))));
        println!("    {}", indent(&t(lang, Msg::HandoffNext(&h.next))));
    }
    heading(Msg::HeadingDecisions, c.decisions.is_empty());
    for d in &c.decisions {
        println!("  {}  {}", indent(&d.content), d.at);
        if !d.reason.is_empty() {
            println!("    {}", indent(&t(lang, Msg::DecisionReason(&d.reason))));
        }
    }
}

/// Keeps the later lines of multi-line text under the first one.
fn indent(text: &str) -> String {
    indent_by(text, 4)
}

fn indent_by(text: &str, spaces: usize) -> String {
    visible(&text.replace("\r\n", "\n"), true)
        .trim_end()
        .replace('\n', &format!("\n{}", " ".repeat(spaces)))
}
