//! Обёртка переподключения вокруг ssh в окне терминала (WezTerm).
//!
//!   ssh-reconnect [--retry <base64(JSON argv)>] -- <command> [args...]
//!
//! Правила продублированы в `src/claude-wt/ssh-reconnect.js` и
//! `reconnect-helpers.js` (откат, когда exe нет), менять вместе.
//! Пока команда жива, консоль не читается: иначе обёртка крала бы нажатия у ssh.

use std::ffi::OsString;
use std::io::Write;
use std::process::{exit, Command};
use std::time::{Duration, Instant};

const USAGE: &str = "usage: ssh-reconnect [--retry <b64>] -- <command> [args...]";
const LOST: &str = "Соединение потеряно. Enter — переподключиться, другая клавиша — закрыть.";
/// Повтор, упавший быстрее этого, считается «возобновить не удалось».
const RETRY_QUICK: Duration = Duration::from_millis(15000);

#[derive(Debug, PartialEq)]
enum Step {
    Exit(i32),
    Ask { message: String, next_retry: bool },
}

fn decode_base64(b64: &str) -> Option<Vec<u8>> {
    let (mut out, mut acc, mut bits) = (Vec::new(), 0u32, 0);
    for c in b64.trim_end_matches('=').bytes() {
        let value = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            _ => return None,
        };
        acc = (acc << 6) | u32::from(value);
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((acc >> bits) as u8);
        }
    }
    Some(out)
}

/// Команда повтора: JSON-массив непустой и только из строк, иначе `None`.
fn decode_argv(b64: &str) -> Option<Vec<String>> {
    let argv: Vec<String> = serde_json::from_slice(&decode_base64(b64)?).ok()?;
    (!argv.is_empty()).then_some(argv)
}

/// Исходная команда и повтор. `None` — нет `--` или команда пуста.
/// Битый `--retry` — повтора нет, но исходная команда всё равно запускается.
fn parse_args(args: Vec<OsString>) -> Option<(Vec<OsString>, Option<Vec<OsString>>)> {
    let mut own = args;
    let sep = own.iter().position(|a| a == "--")?;
    let original = own.split_off(sep + 1);
    own.pop();
    if original.is_empty() {
        return None;
    }
    let retry = own
        .iter()
        .position(|a| a == "--retry")
        .and_then(|at| decode_argv(own.get(at + 1)?.to_str()?))
        .map(|argv| argv.into_iter().map(OsString::from).collect());
    Some((original, retry))
}

/// Что делать после выхода очередной попытки; `code: None` — убита сигналом.
fn next_step(code: Option<i32>, is_retry: bool, elapsed: Duration, has_retry: bool) -> Step {
    match code {
        // 129 / 130 / 143 — сессию закрыли сигналом. Раньше быстрого повтора,
        // иначе закрытая сразу после возобновления сойдёт за «не удалось».
        Some(0 | 129 | 130 | 143) => Step::Exit(0),
        // 255 — код самого ssh, -1 (беззнаковый 4294967295) — OpenSSH для Windows.
        Some(255 | -1) => Step::Ask {
            message: LOST.into(),
            next_retry: has_retry,
        },
        _ if is_retry && elapsed < RETRY_QUICK => Step::Ask {
            // Беззнаковым, как его показывают node и WezTerm.
            message: format!(
                "Возобновить сессию не удалось (код {}). Enter — запустить исходную команду, другая клавиша — закрыть.",
                code.unwrap_or(1) as u32
            ),
            next_retry: false,
        },
        _ => Step::Exit(code.unwrap_or(1)),
    }
}

/// Что значит нажатие в вопросе: `Some(true)` — Enter, `Some(false)` — другая
/// клавиша, `None` — не ответ, ждать дальше.
#[cfg(any(windows, test))]
fn key_answer(key_down: bool, unit: u16, vk: u16) -> Option<bool> {
    // Без символа: Clear, PgUp..стрелки, Insert, Delete и F1..F12 — на них node тоже
    // закрывал. Одиночные Shift, Ctrl, Alt, Win и PrintScreen — не ответ.
    let pressed =
        key_down && (unit != 0 || matches!(vk, 0x0C | 0x21..=0x28 | 0x2D | 0x2E | 0x70..=0x7B));
    pressed.then(|| unit == u16::from(b'\r') || unit == u16::from(b'\n'))
}

#[cfg(windows)]
mod console {
    use std::ffi::c_void;

    type Handle = *mut c_void;

    const STD_INPUT_HANDLE: u32 = -10i32 as u32;
    const STD_OUTPUT_HANDLE: u32 = -11i32 as u32;
    const ENABLE_PROCESSED_OUTPUT: u32 = 0x1;
    const ENABLE_VIRTUAL_TERMINAL_PROCESSING: u32 = 0x4;
    const CTRL_BREAK_EVENT: u32 = 1;
    const KEY_EVENT: u16 = 1;

    /// `INPUT_RECORD` с веткой `KEY_EVENT_RECORD`; прочие ветки не читаются.
    #[repr(C)]
    #[derive(Default)]
    struct InputRecord {
        event_type: u16,
        key_down: i32,
        repeat: u16,
        vk: u16,
        scan: u16,
        unit: u16,
        control: u32,
    }
    const _: () = assert!(std::mem::size_of::<InputRecord>() == 20);

    #[link(name = "kernel32")]
    extern "system" {
        fn GetStdHandle(which: u32) -> Handle;
        fn GetConsoleMode(handle: Handle, mode: *mut u32) -> i32;
        fn SetConsoleMode(handle: Handle, mode: u32) -> i32;
        fn ReadConsoleInputW(
            handle: Handle,
            buffer: *mut InputRecord,
            length: u32,
            read: *mut u32,
        ) -> i32;
        fn FlushConsoleInputBuffer(handle: Handle) -> i32;
        fn SetConsoleCtrlHandler(
            handler: Option<unsafe extern "system" fn(u32) -> i32>,
            add: i32,
        ) -> i32;
    }

    unsafe extern "system" fn on_ctrl(event: u32) -> i32 {
        // Только Ctrl+C и Ctrl+Break: закрытие окна и выход из системы — по умолчанию.
        i32::from(event <= CTRL_BREAK_EVENT)
    }

    /// Ctrl+C до того, как ssh перевёл консоль в сырой режим, не должен убить
    /// обёртку раньше ssh. Своя функция, а не `NULL`: «игнорировать Ctrl+C»
    /// унаследовал бы и ssh.
    pub fn survive_ctrl_c() {
        // SAFETY: обработчик — `'static` функция без состояния.
        unsafe { SetConsoleCtrlHandler(Some(on_ctrl), 1) };
    }

    /// Цвет вопроса: после ssh режим вывода может быть без разбора ESC.
    pub fn enable_colors() {
        // SAFETY: указатель на локальную переменную, чужой хэндл даёт отказ.
        unsafe {
            let output = GetStdHandle(STD_OUTPUT_HANDLE);
            let mut mode = 0;
            if GetConsoleMode(output, &mut mode) != 0 {
                SetConsoleMode(
                    output,
                    mode | ENABLE_PROCESSED_OUTPUT | ENABLE_VIRTUAL_TERMINAL_PROCESSING,
                );
            }
        }
    }

    /// Дождаться клавиши; `true` — Enter. Не консоль — `false`.
    ///
    /// Записями ввода, как libuv в node, а не `ReadConsoleW`: тот молча
    /// глотает Esc и клавиши без символа.
    pub fn read_enter() -> bool {
        // SAFETY: запись и счётчик — локальные, длина буфера — одна запись.
        unsafe {
            let input = GetStdHandle(STD_INPUT_HANDLE);
            let mut mode = 0;
            if GetConsoleMode(input, &mut mode) == 0 {
                return false;
            }
            // Режим 0, без ENABLE_VIRTUAL_TERMINAL_INPUT, и сброс очереди: иначе
            // отчёты мыши и фокуса от оборванной сессии сойдут за клавишу и
            // закроют окно.
            SetConsoleMode(input, 0);
            FlushConsoleInputBuffer(input);
            let enter = loop {
                let (mut record, mut read) = (InputRecord::default(), 0u32);
                if ReadConsoleInputW(input, &mut record, 1, &mut read) == 0 || read != 1 {
                    break false;
                }
                if record.event_type != KEY_EVENT {
                    continue;
                }
                let answer = super::key_answer(record.key_down != 0, record.unit, record.vk);
                if let Some(enter) = answer {
                    break enter;
                }
            };
            SetConsoleMode(input, mode);
            enter
        }
    }
}

#[cfg(not(windows))]
mod console {
    pub fn survive_ctrl_c() {}
    pub fn enable_colors() {}
    pub fn read_enter() -> bool {
        false
    }
}

/// Запустить команду с унаследованной консолью и дождаться её.
fn run(argv: &[OsString]) -> Option<i32> {
    match Command::new(&argv[0]).args(&argv[1..]).status() {
        Ok(status) => status.code(),
        Err(error) => {
            eprintln!("ssh-reconnect: {}: {error}", argv[0].to_string_lossy());
            Some(1)
        }
    }
}

/// Не `print!`: тот паникует, когда вывод уже закрыт.
fn say(text: &str) {
    let mut out = std::io::stdout();
    let _ = out.write_all(text.as_bytes()).and_then(|()| out.flush());
}

fn main() {
    let Some((original, retry)) = parse_args(std::env::args_os().skip(1).collect()) else {
        eprintln!("{USAGE}");
        exit(2);
    };
    console::survive_ctrl_c();
    let mut is_retry = false;
    loop {
        let argv = retry.as_ref().filter(|_| is_retry).unwrap_or(&original);
        let started = Instant::now();
        let code = run(argv);
        match next_step(code, is_retry, started.elapsed(), retry.is_some()) {
            Step::Exit(code) => exit(code),
            Step::Ask {
                message,
                next_retry,
            } => {
                console::enable_colors();
                say(&format!("\r\n\x1b[33m{message}\x1b[0m\r\n"));
                if !console::read_enter() {
                    exit(0);
                }
                is_retry = next_retry;
                say("\r\nПереподключение…\r\n");
            }
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    // encodeArgv() из reconnect-helpers.js на argv ниже.
    const B64: &str = "WyJzc2giLCItdCIsImgiLCJwcmludGYgJ1xcMDMzXTEzMzcnICYmIGV4ZWMgJFNIRUxMIC1pYyAnY2QgLS0gXCIkMVwiOyBlY2hvIDEwMCUnIHggJy/Qv9GD0YLRjCDRgSDQv9GA0L7QsdC10LvQvtC8JyJd";

    fn argv() -> Vec<String> {
        [
            "ssh",
            "-t",
            "h",
            r#"printf '\033]1337' && exec $SHELL -ic 'cd -- "$1"; echo 100%' x '/путь с пробелом'"#,
        ]
        .map(String::from)
        .to_vec()
    }

    fn os(args: &[&str]) -> Vec<OsString> {
        args.iter().map(OsString::from).collect()
    }

    fn step(code: i32, is_retry: bool, ms: u64, has_retry: bool) -> Step {
        next_step(Some(code), is_retry, Duration::from_millis(ms), has_retry)
    }

    fn asks(step: Step) -> (String, bool) {
        match step {
            Step::Ask {
                message,
                next_retry,
            } => (message, next_retry),
            other => panic!("ждали вопрос, получили {other:?}"),
        }
    }

    #[test]
    fn decode_argv_keeps_quotes_and_cyrillic() {
        assert_eq!(decode_argv(B64), Some(argv()));
    }

    #[test]
    fn decode_argv_rejects_garbage() {
        // '', мусор, {"a":1}, [], [1], "ssh"
        for bad in [
            "",
            "not-base64!",
            "%%",
            "eyJhIjoxfQ==",
            "W10=",
            "WzFd",
            "InNzaCI=",
        ] {
            assert_eq!(decode_argv(bad), None, "{bad}");
        }
    }

    #[test]
    fn parse_args_splits_original_and_retry() {
        assert_eq!(
            parse_args(os(&["--retry", B64, "--", "ssh", "-t", "h", "cmd"])),
            Some((
                os(&["ssh", "-t", "h", "cmd"]),
                Some(argv().into_iter().map(OsString::from).collect())
            ))
        );
    }

    #[test]
    fn parse_args_keeps_inner_separator() {
        assert_eq!(
            parse_args(os(&["--", "a", "--", "b"])),
            Some((os(&["a", "--", "b"]), None))
        );
    }

    #[test]
    fn parse_args_runs_without_or_with_broken_retry() {
        for args in [
            &["--", "ssh"][..],
            &["--retry", "%%", "--", "ssh"],
            &["--retry", "--", "ssh"],
        ] {
            assert_eq!(parse_args(os(args)), Some((os(&["ssh"]), None)), "{args:?}");
        }
    }

    #[test]
    fn parse_args_refuses_without_command() {
        assert_eq!(parse_args(os(&["ssh"])), None);
        assert_eq!(parse_args(os(&["--retry", "x", "--"])), None);
    }

    #[test]
    fn zero_exits_zero() {
        assert_eq!(step(0, false, 1, true), Step::Exit(0));
    }

    #[test]
    fn lost_connection_asks_and_retries() {
        // 4294967295 от OpenSSH для Windows приходит в i32 как -1.
        for code in [255, -1, 4294967295u32 as i32] {
            for is_retry in [false, true] {
                let (message, next_retry) = asks(step(code, is_retry, 60000, true));
                assert_eq!(
                    message,
                    "Соединение потеряно. Enter — переподключиться, другая клавиша — закрыть."
                );
                assert!(next_retry);
            }
        }
    }

    #[test]
    fn lost_connection_without_retry_runs_original() {
        assert!(!asks(step(255, false, 1, false)).1);
    }

    #[test]
    fn quickly_failed_retry_offers_original() {
        let (message, next_retry) = asks(step(1, true, 14999, true));
        assert_eq!(
            message,
            "Возобновить сессию не удалось (код 1). Enter — запустить исходную команду, другая клавиша — закрыть."
        );
        assert!(!next_retry);
    }

    #[test]
    fn other_codes_pass_through() {
        assert_eq!(step(1, true, 15000, true), Step::Exit(1));
        assert_eq!(step(2, false, 1, true), Step::Exit(2));
    }

    #[test]
    fn closed_by_signal_exits_zero_even_if_quick() {
        for code in [129, 130, 143] {
            for is_retry in [false, true] {
                for ms in [14999, 60000] {
                    assert_eq!(step(code, is_retry, ms, true), Step::Exit(0));
                }
            }
        }
    }

    #[test]
    fn killed_by_signal_exits_one() {
        assert_eq!(
            next_step(None, false, Duration::from_millis(1), true),
            Step::Exit(1)
        );
    }

    #[test]
    fn enter_is_cr_or_lf_only() {
        for key in ['\r', '\n'] {
            assert_eq!(key_answer(true, key as u16, 0x0D), Some(true));
        }
        for key in ['\x03', 'q', ' ', '\x1b'] {
            assert_eq!(key_answer(true, key as u16, 0x51), Some(false), "{key:?}");
        }
    }

    #[test]
    fn keys_without_a_character_close_like_in_node() {
        // Clear, PgUp, стрелка, Insert, Delete, F1, F12.
        for vk in [0x0C, 0x21, 0x26, 0x2D, 0x2E, 0x70, 0x7B] {
            assert_eq!(key_answer(true, 0, vk), Some(false), "{vk:#x}");
        }
    }

    #[test]
    fn releases_and_modifiers_are_not_an_answer() {
        assert_eq!(key_answer(false, u16::from(b'\r'), 0x0D), None);
        // Shift, Ctrl, Alt, CapsLock, Win, Select, Print, Execute, PrintScreen.
        for vk in [0x10, 0x11, 0x12, 0x14, 0x5B, 0x29, 0x2A, 0x2B, 0x2C] {
            assert_eq!(key_answer(true, 0, vk), None, "{vk:#x}");
        }
    }
}
