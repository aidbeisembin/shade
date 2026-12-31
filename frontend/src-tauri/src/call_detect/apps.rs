//! Программы, про которые Shade вообще спрашивает. Всё, чего здесь нет, не показывается:
//! диктовка, диктофоны, OBS, QuickTime и любая незнакомая программа молчат сами собой.

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    /// Программа для звонков: микрофон и звук в ней самой уже значат звонок.
    Calls,
    /// Браузер на Chromium: нужна пометка WebRTC, иначе это голосовой ввод.
    Chromium,
    /// Safari и Firefox: пометки нет, микрофон и звук держатся дольше.
    OtherBrowser,
}

#[derive(Debug, PartialEq, Eq)]
pub struct App {
    /// Имя для настроек и текстов (`lib/calls.ts`). Хранится у человека на диске:
    /// не переименовывать.
    pub id: &'static str,
    pub kind: Kind,
    pub bundles: &'static [&'static str],
}

impl App {
    /// Конец звонка виден надёжно: выключенный микрофон на него не похож. Включаем только там,
    /// где это показал замер (`docs/case/metrics.md`): у Chromium пометка держится весь звонок.
    pub fn end_is_known(&self) -> bool {
        self.kind == Kind::Chromium
    }
}

const fn calls(id: &'static str, bundles: &'static [&'static str]) -> App {
    App { id, kind: Kind::Calls, bundles }
}
const fn chromium(id: &'static str, bundles: &'static [&'static str]) -> App {
    App { id, kind: Kind::Chromium, bundles }
}
const fn other(id: &'static str, bundles: &'static [&'static str]) -> App {
    App { id, kind: Kind::OtherBrowser, bundles }
}

pub const APPS: &[App] = &[
    calls("zoom", &["us.zoom.xos"]),
    calls("teams", &["com.microsoft.teams2", "com.microsoft.teams"]),
    calls("telegram", &["ru.keepcoder.Telegram", "com.tdesktop.Telegram", "org.telegram.desktop"]),
    calls("whatsapp", &["net.whatsapp.WhatsApp"]),
    // Звук FaceTime и звонков с iPhone держит системная служба, а не само окно
    calls("facetime", &["com.apple.FaceTime", "com.apple.avconferenced"]),
    calls("slack", &["com.tinyspeck.slackmacgap"]),
    calls("discord", &["com.hnc.Discord"]),
    calls("webex", &["Cisco-Systems.Spark", "com.webex.meetingmanager", "com.cisco.webexmeetingsapp"]),
    // Точное имя на Mac не проверено (приложения под рукой нет), см. `find`
    calls("telemost", &["ru.yandex.telemost"]),
    chromium("chrome", &["com.google.Chrome", "com.google.Chrome.beta", "com.google.Chrome.dev", "com.google.Chrome.canary"]),
    chromium("yandex", &["ru.yandex.desktop.yandex-browser"]),
    chromium("edge", &["com.microsoft.edgemac"]),
    chromium("arc", &["company.thebrowser.Browser"]),
    chromium("dia", &["company.thebrowser.dia"]),
    chromium("brave", &["com.brave.Browser"]),
    chromium("opera", &["com.operasoftware.Opera"]),
    chromium("vivaldi", &["com.vivaldi.Vivaldi"]),
    chromium("comet", &["ai.perplexity.comet"]),
    chromium("chromium", &["org.chromium.Chromium"]),
    other("safari", &["com.apple.Safari", "com.apple.SafariTechnologyPreview"]),
    other("firefox", &["org.mozilla.firefox"]),
];

pub fn find(bundle_id: &str) -> Option<&'static App> {
    APPS.iter().find(|a| a.bundles.iter().any(|b| b.eq_ignore_ascii_case(bundle_id))).or_else(|| {
        let id = bundle_id.to_ascii_lowercase();
        (id.starts_with("ru.yandex.") && id.contains("telemost")).then(|| by_id("telemost")).flatten()
    })
}

pub fn by_id(id: &str) -> Option<&'static App> {
    APPS.iter().find(|a| a.id == id)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeSet;

    #[test]
    fn ids_and_bundles_are_unique() {
        let ids: BTreeSet<_> = APPS.iter().map(|a| a.id).collect();
        assert_eq!(ids.len(), APPS.len());
        let bundles: Vec<_> = APPS.iter().flat_map(|a| a.bundles).collect();
        assert_eq!(bundles.iter().collect::<BTreeSet<_>>().len(), bundles.len());
    }

    #[test]
    fn unknown_dictation_and_recorders_are_never_offered() {
        for id in [
            "com.apple.VoiceMemos",
            "com.obsproject.obs-studio",
            "com.apple.QuickTimePlayerX",
            "com.apple.CoreSpeech",
            "ai.gigatype.app",
            "com.openai.chat",
            "com.openai.codex",
            "com.aidbeisembin.shade",
            "",
        ] {
            assert_eq!(find(id), None, "{id}");
        }
    }

    #[test]
    fn telemost_is_found_by_part_of_the_name() {
        assert_eq!(find("ru.yandex.desktop.Telemost").map(|a| a.id), Some("telemost"));
        assert_eq!(find("com.example.telemost"), None);
        assert_eq!(find("ru.yandex.desktop.music"), None);
    }
}
