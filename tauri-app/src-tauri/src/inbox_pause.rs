//! Пауза входящих — зеркало состояния для пункта меню и окна настроек.
//!
//! Пауза живёт только в памяти службы node и не переживает её перезапуск.
//! Служба пишет каждое изменение служебной строкой в stdout, `pump_output`
//! отдаёт такие строки сюда, а не в лог. Как и `mqtt_link`, модуль чистый:
//! без типов tauri, чтобы тесты шли обычным `cargo test`.

use serde::{Deserialize, Serialize};

/// Начало служебной строки. Пара — маркер в `src/claude-wt/inbox-pause-helpers.js`.
pub const INBOX_MARKER: &str = "@@w11m-inbox ";

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct InboxPause {
    pub paused: bool,
    /// Когда пауза кончится, мс с эпохи. Нет — пауза бессрочная.
    #[serde(default)]
    pub until: Option<i64>,
    /// Время окончания по местным часам («14:30») — считает node.
    #[serde(default)]
    pub label: Option<String>,
}

/// Служебная строка → состояние. `None` — строка не наша или испорчена: тогда
/// она уходит в лог как обычный вывод.
pub fn parse_line(line: &str) -> Option<InboxPause> {
    let json = line.trim().strip_prefix(INBOX_MARKER)?;
    serde_json::from_str(json).ok()
}

impl InboxPause {
    pub fn submenu_label(&self) -> String {
        match (self.paused, self.label.as_deref()) {
            (false, _) => "Pause inbox".to_string(),
            (true, Some(label)) => format!("Inbox: paused until {label}"),
            (true, None) => "Inbox: paused".to_string(),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_every_shape_of_the_line() {
        assert_eq!(parse_line("@@w11m-inbox {\"paused\":false}"), Some(InboxPause::default()));
        assert_eq!(
            parse_line("@@w11m-inbox {\"paused\":true}"),
            Some(InboxPause { paused: true, until: None, label: None })
        );
        let p = parse_line("@@w11m-inbox {\"paused\":true,\"until\":1000,\"label\":\"14:30\"}").unwrap();
        assert_eq!(p.until, Some(1000));
        assert_eq!(p.label.as_deref(), Some("14:30"));
    }

    #[test]
    fn line_ending_from_windows_does_not_break_it() {
        assert_eq!(parse_line("@@w11m-inbox {\"paused\":false}\r\n"), Some(InboxPause::default()));
    }

    #[test]
    fn submenu_names_the_state() {
        assert_eq!(parse_line("@@w11m-inbox {\"paused\":true}").unwrap().submenu_label(), "Inbox: paused");
        let p = parse_line("@@w11m-inbox {\"paused\":true,\"until\":1000,\"label\":\"14:30\"}").unwrap();
        assert_eq!(p.submenu_label(), "Inbox: paused until 14:30");
        assert_eq!(InboxPause::default().submenu_label(), "Pause inbox");
    }

    #[test]
    fn foreign_or_broken_line_is_not_a_state() {
        assert_eq!(parse_line("@@w11m-link {\"state\":\"off\"}"), None);
        assert_eq!(parse_line("@@w11m-inbox {broken"), None);
        assert_eq!(parse_line("[inbox] watching"), None);
    }
}
