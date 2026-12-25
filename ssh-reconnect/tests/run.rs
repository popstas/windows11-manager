#![cfg(unix)]

use std::process::{Command, Output, Stdio};

fn run(args: &[&str]) -> Output {
    Command::new(env!("CARGO_BIN_EXE_ssh-reconnect"))
        .args(args)
        .stdin(Stdio::null())
        .output()
        .unwrap()
}

#[test]
fn closed_by_signal_code_becomes_zero() {
    assert_eq!(run(&["--", "sh", "-c", "exit 143"]).status.code(), Some(0));
}

#[test]
fn other_code_passes_through() {
    assert_eq!(run(&["--", "sh", "-c", "exit 7"]).status.code(), Some(7));
}

#[test]
fn lost_connection_without_console_asks_and_closes() {
    let out = run(&["--", "sh", "-c", "exit 255"]);
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(
        String::from_utf8(out.stdout).unwrap(),
        "\r\n\x1b[33mСоединение потеряно. Enter — переподключиться, другая клавиша — закрыть.\x1b[0m\r\n"
    );
}

#[test]
fn arguments_reach_the_command_unchanged() {
    let args = [
        r#"a "b" 'c'"#,
        "$HOME %PATH%; x",
        "кириллица с пробелом",
        "",
    ];
    let mut call = vec!["--", "sh", "-c", r#"printf '[%s]' "$@""#, "sh"];
    call.extend(args);
    let out = run(&call);
    assert_eq!(out.status.code(), Some(0));
    assert_eq!(
        String::from_utf8(out.stdout).unwrap(),
        args.map(|a| format!("[{a}]")).concat()
    );
}

#[test]
fn without_separator_is_usage_error() {
    let out = run(&["ssh"]);
    assert_eq!(out.status.code(), Some(2));
    assert!(String::from_utf8(out.stderr)
        .unwrap()
        .starts_with("usage: ssh-reconnect"));
}

#[test]
fn missing_command_reports_and_exits_one() {
    let out = run(&["--", "no-such-command-w11m"]);
    assert_eq!(out.status.code(), Some(1));
    assert!(String::from_utf8(out.stderr)
        .unwrap()
        .starts_with("ssh-reconnect: no-such-command-w11m: "));
}
