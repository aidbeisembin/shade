//! Окно плашки: панель AppKit поверх всего, которая не забирает фокус и не активирует Shade.
//! Страница внутри своя и маленькая (`src/pages/call.tsx`), окно живёт, только пока показано.
//!
//! Почему не обычное окно: нажатие в обычном окне делает Shade передней программой, и созвон
//! теряет клавиатуру. Поверх чужого полного экрана система тоже пускает только такую панель.
//!
//! Все функции с пометкой «главный поток» вызывать через `run_on_main_thread`.

use super::apps::App;
use super::place::{self, Rect, Screen};
use cidre::{arc, cf};
use core_graphics::geometry::{CGPoint, CGRect, CGSize};
use objc::declare::ClassDecl;
use objc::runtime::{Class, Object, Sel, BOOL, NO, YES};
use objc::{class, msg_send, sel, sel_impl};
use std::ffi::{c_char, CString};
use std::sync::atomic::{AtomicPtr, Ordering};
use std::sync::OnceLock;
use tauri::{AppHandle, Manager, WebviewUrl, WebviewWindow, WebviewWindowBuilder};

pub const LABEL: &str = "call";
const APPEAR_SECS: f64 = 0.28;
const LEAVE_SECS: f64 = 0.16;

const STYLE_NONACTIVATING: u64 = 1 << 7;
/// Поверх полного экрана: уровень строки состояния.
const LEVEL_STATUS: i64 = 25;
const ALL_SPACES: u64 = 1 << 0;
const STATIONARY: u64 = 1 << 4;
const IGNORES_CYCLE: u64 = 1 << 6;
const FULL_SCREEN_AUXILIARY: u64 = 1 << 8;
const SHARING_NONE: u64 = 0;

fn panel_class() -> &'static Class {
    static CLASS: OnceLock<&'static Class> = OnceLock::new();
    CLASS.get_or_init(|| {
        extern "C" fn no(_: &Object, _: Sel) -> BOOL {
            NO
        }
        let Some(mut decl) = ClassDecl::new("ShadeCallPanel", class!(NSPanel)) else {
            return class!(NSPanel);
        };
        unsafe {
            // Клавиатура остаётся у созвона, что бы ни нажали на плашке
            decl.add_method(sel!(canBecomeKeyWindow), no as extern "C" fn(&Object, Sel) -> BOOL);
            decl.add_method(sel!(canBecomeMainWindow), no as extern "C" fn(&Object, Sel) -> BOOL);
        }
        decl.register()
    })
}

/// Панель на экране. Меняется только в главном потоке, окно плашки одно.
static PANEL: AtomicPtr<Object> = AtomicPtr::new(std::ptr::null_mut());

/// Открытое меню плашки.
static MENU: AtomicPtr<Object> = AtomicPtr::new(std::ptr::null_mut());

fn panel() -> Option<*mut Object> {
    let p = PANEL.load(Ordering::Relaxed);
    (!p.is_null()).then_some(p)
}

/// Создать скрытую панель. Главный поток. Покажет её `present`, когда страница нарисуется.
///
/// Tauri умеет только NSWindow. Подменить класс готового окна нельзя: за ним наблюдают WebKit и
/// AppKit (KVO), и с затёртой подменой программа падает при закрытии вместе с идущей записью
/// (проверено). Поэтому панель своя, а содержимое окна Tauri переезжает в неё; само окно остаётся
/// скрытой оболочкой, через неё идут команды и события страницы.
pub fn create(app: &AppHandle) -> tauri::Result<()> {
    if app.get_webview_window(LABEL).is_some() {
        return Ok(());
    }
    let window = WebviewWindowBuilder::new(app, LABEL, WebviewUrl::App("call".into()))
        .title("Shade")
        .inner_size(460.0, 64.0)
        .visible(false)
        .focused(false)
        .decorations(false)
        .transparent(true)
        .resizable(false)
        .skip_taskbar(true)
        .accept_first_mouse(true)
        .build()?;
    let shell = window.ns_window()? as *mut Object;
    // SAFETY: живое окно, главный поток
    unsafe {
        let p: *mut Object = msg_send![panel_class(), alloc];
        let p: *mut Object = msg_send![p,
            initWithContentRect: CGRect::new(&CGPoint::new(0.0, 0.0), &CGSize::new(460.0, 64.0))
            styleMask: STYLE_NONACTIVATING
            backing: 2u64
            defer: NO];
        let _: () = msg_send![p, setReleasedWhenClosed: NO];
        let _: () = msg_send![p, setOpaque: NO];
        let clear: *mut Object = msg_send![class!(NSColor), clearColor];
        let _: () = msg_send![p, setBackgroundColor: clear];
        let _: () = msg_send![p, setHidesOnDeactivate: NO];
        let _: () = msg_send![p, setLevel: LEVEL_STATUS];
        let _: () = msg_send![p, setCollectionBehavior: ALL_SPACES | STATIONARY | IGNORES_CYCLE | FULL_SCREEN_AUXILIARY];
        // Снимки для PR: только в отладочной сборке и только по переменной окружения
        if !(cfg!(debug_assertions) && std::env::var_os("SHADE_CALL_SHOT").is_some()) {
            let _: () = msg_send![p, setSharingType: SHARING_NONE];
        }
        let _: () = msg_send![p, setHasShadow: YES];
        let _: () = msg_send![p, setAnimationBehavior: 2i64]; // без системной анимации появления
        move_content(shell, p);
        PANEL.store(p, Ordering::Relaxed);
    }
    Ok(())
}

unsafe fn move_content(from: *mut Object, to: *mut Object) {
    let content: *mut Object = msg_send![from, contentView];
    let _: () = msg_send![content, retain];
    let empty: *mut Object = msg_send![class!(NSView), new];
    let _: () = msg_send![from, setContentView: empty];
    let _: () = msg_send![empty, release];
    let _: () = msg_send![to, setContentView: content];
    let _: () = msg_send![content, release];
}

/// Закрыть панель и её оболочку. Главный поток.
pub fn destroy(window: &WebviewWindow) {
    let p = PANEL.swap(std::ptr::null_mut(), Ordering::Relaxed);
    if let (false, Ok(shell)) = (p.is_null(), window.ns_window()) {
        // SAFETY: панель создана в create и больше никому не отдана, главный поток
        unsafe {
            let _: () = msg_send![p, orderOut: std::ptr::null::<Object>()];
            move_content(p, shell as *mut Object);
            let _: () = msg_send![p, close];
            let _: () = msg_send![p, autorelease];
        }
    }
    if let Err(e) = window.destroy() {
        log::warn!("[calls] окно плашки не закрылось: {e}");
    }
}

/// Показать под строкой меню нужного монитора. Главный поток. Возвращает место на экране.
pub fn present(app: Option<&App>, w: f64, h: f64) -> Option<Rect> {
    let ns = panel()?;
    let screen = place::pick_screen(&screens(), app.and_then(call_window), mouse())?;
    let rect = place::top_center(&screen, w, h);
    let calm = reduce_motion();
    // SAFETY: живое окно, главный поток
    unsafe {
        let from = Rect { y: rect.y + if calm { 0.0 } else { 12.0 }, ..rect };
        let _: () = msg_send![ns, setFrame: cg(from) display: YES];
        let _: () = msg_send![ns, setAlphaValue: 0.0f64];
        let _: () = msg_send![ns, orderFrontRegardless];
        animate(APPEAR_SECS, || {
            let proxy: *mut Object = msg_send![ns, animator];
            let _: () = msg_send![proxy, setAlphaValue: 1.0f64];
            let _: () = msg_send![proxy, setFrame: cg(rect) display: YES];
        });
    }
    Some(rect)
}

/// Новый размер на том же месте: верх и середина не двигаются. Главный поток.
pub fn resize(now: Rect, w: f64, h: f64) -> Option<Rect> {
    let ns = panel()?;
    let rect = Rect { x: (now.x + (now.w - w) / 2.0).round(), y: now.y + now.h - h, w, h };
    // SAFETY: живое окно, главный поток
    unsafe {
        if reduce_motion() {
            let _: () = msg_send![ns, setFrame: cg(rect) display: YES];
        } else {
            animate(APPEAR_SECS, || {
                let proxy: *mut Object = msg_send![ns, animator];
                let _: () = msg_send![proxy, setFrame: cg(rect) display: YES];
            });
        }
        let _: () = msg_send![ns, invalidateShadow];
    }
    Some(rect)
}

/// Меню из одного пункта под точкой страницы (x, y от левого верхнего угла плашки). Главный поток.
/// Возвращается, когда меню закрыли; `true`, если пункт выбрали. Меню Tauri здесь не подходит: оно
/// ищет место по скрытой оболочке и открывается внизу экрана.
pub fn menu(label: &str, at: Rect, x: f64, y: f64) -> bool {
    // SAFETY: главный поток, меню живёт до конца функции
    unsafe {
        let menu: *mut Object = msg_send![class!(NSMenu), new];
        let _: () = msg_send![menu, setAutoenablesItems: NO];
        let item: *mut Object = msg_send![menu, addItemWithTitle: nsstring(label) action: sel!(description) keyEquivalent: nsstring("")];
        let _: () = msg_send![item, setTarget: menu];
        let _: () = msg_send![item, setEnabled: YES];
        MENU.store(menu, Ordering::Relaxed);
        let place = CGPoint::new(at.x + x, at.y + at.h - y);
        let none = std::ptr::null_mut::<Object>();
        let chosen: BOOL = msg_send![menu, popUpMenuPositioningItem: none atLocation: place inView: none];
        MENU.store(none, Ordering::Relaxed);
        let _: () = msg_send![menu, autorelease];
        chosen == YES
    }
}

/// Погасить. Закрывает окно вызвавший, через `LEAVE`. Главный поток.
pub fn fade_out() {
    let open = MENU.load(Ordering::Relaxed);
    if !open.is_null() {
        // Звонок кончился при открытом меню: без плашки ему не место
        let _: () = unsafe { msg_send![open, cancelTracking] };
    }
    let Some(ns) = panel() else { return };
    // SAFETY: живое окно, главный поток
    unsafe {
        animate(LEAVE_SECS, || {
            let proxy: *mut Object = msg_send![ns, animator];
            let _: () = msg_send![proxy, setAlphaValue: 0.0f64];
        });
    }
}

pub const LEAVE: std::time::Duration = std::time::Duration::from_millis(200);

unsafe fn animate(secs: f64, body: impl FnOnce()) {
    let ctx = class!(NSAnimationContext);
    let _: () = msg_send![ctx, beginGrouping];
    let current: *mut Object = msg_send![ctx, currentContext];
    let _: () = msg_send![current, setDuration: secs];
    let name = nsstring("easeOut");
    let curve: *mut Object = msg_send![class!(CAMediaTimingFunction), functionWithName: name];
    let _: () = msg_send![current, setTimingFunction: curve];
    body();
    let _: () = msg_send![ctx, endGrouping];
}

fn reduce_motion() -> bool {
    unsafe {
        let ws: *mut Object = msg_send![class!(NSWorkspace), sharedWorkspace];
        let on: BOOL = msg_send![ws, accessibilityDisplayShouldReduceMotion];
        on == YES
    }
}

pub fn mouse() -> (f64, f64) {
    let p: CGPoint = unsafe { msg_send![class!(NSEvent), mouseLocation] };
    (p.x, p.y)
}

fn screens() -> Vec<Screen> {
    #[repr(C)]
    #[derive(Clone, Copy)]
    struct Insets {
        top: f64,
        left: f64,
        bottom: f64,
        right: f64,
    }
    unsafe {
        let list: *mut Object = msg_send![class!(NSScreen), screens];
        let count: usize = msg_send![list, count];
        (0..count)
            .map(|i| {
                let s: *mut Object = msg_send![list, objectAtIndex: i];
                let frame: CGRect = msg_send![s, frame];
                let visible: CGRect = msg_send![s, visibleFrame];
                let insets: Insets = msg_send![s, safeAreaInsets];
                Screen { frame: rect(frame), visible: rect(visible), notch: insets.top }
            })
            .collect()
    }
}

/// Переднее обычное окно программы созвона, в координатах AppKit. Заголовки не читаются:
/// для них нужно разрешение на запись экрана, для места окна не нужно.
fn call_window(app: &App) -> Option<Rect> {
    let pids = pids(app);
    if pids.is_empty() {
        return None;
    }
    #[link(name = "CoreGraphics", kind = "framework")]
    extern "C" {
        fn CGWindowListCopyWindowInfo(option: u32, relative: u32) -> Option<arc::R<cf::ArrayOf<cf::Dictionary>>>;
    }
    const ON_SCREEN: u32 = 1;
    const NO_DESKTOP: u32 = 1 << 4;
    let main_height = screens().first()?.frame.h;
    let list = unsafe { CGWindowListCopyWindowInfo(ON_SCREEN | NO_DESKTOP, 0) }?;
    let number = |d: &cf::Dictionary, key: &str| -> Option<f64> {
        d.value(cf::String::from_str(key).as_ref())?.try_as_number()?.to_f64()
    };
    for w in list.iter() {
        let owned = number(w, "kCGWindowOwnerPID").is_some_and(|p| pids.contains(&(p as i32)));
        if !owned || number(w, "kCGWindowLayer") != Some(0.0) {
            continue;
        }
        let Some(b) = w.value(cf::String::from_str("kCGWindowBounds").as_ref()) else { continue };
        if b.get_type_id() != cf::Dictionary::type_id() {
            continue;
        }
        let b: &cf::Dictionary = unsafe { std::mem::transmute(b) };
        let (Some(x), Some(y), Some(w), Some(h)) = (number(b, "X"), number(b, "Y"), number(b, "Width"), number(b, "Height"))
        else {
            continue;
        };
        // Мелкие служебные окна монитор созвона не показывают
        if w >= 200.0 && h >= 150.0 {
            return Some(place::flip(Rect { x, y, w, h }, main_height));
        }
    }
    None
}

fn pids(app: &App) -> Vec<i32> {
    let mut out = Vec::new();
    for id in app.bundles {
        unsafe {
            let list: *mut Object =
                msg_send![class!(NSRunningApplication), runningApplicationsWithBundleIdentifier: nsstring(id)];
            let count: usize = msg_send![list, count];
            for i in 0..count {
                let a: *mut Object = msg_send![list, objectAtIndex: i];
                let pid: i32 = msg_send![a, processIdentifier];
                out.push(pid);
            }
        }
    }
    out
}

/// Строка для AppKit (autorelease).
pub(super) unsafe fn nsstring(s: &str) -> *mut Object {
    let c = CString::new(s).unwrap_or_default();
    let p: *const c_char = c.as_ptr();
    msg_send![class!(NSString), stringWithUTF8String: p]
}

fn cg(r: Rect) -> CGRect {
    CGRect::new(&CGPoint::new(r.x, r.y), &CGSize::new(r.w, r.h))
}
fn rect(r: CGRect) -> Rect {
    Rect { x: r.origin.x, y: r.origin.y, w: r.size.width, h: r.size.height }
}
