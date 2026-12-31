//! Где встать плашке: сверху по центру того монитора, где окно созвона. Чистая геометрия.
//! Координаты AppKit: начало слева снизу, ось вверх.

/// Отступ от строки меню или выреза.
pub const GAP: f64 = 8.0;
/// Строка меню в полном экране спрятана, но выезжает: её место остаётся свободным.
pub const MENU_BAR_MIN: f64 = 24.0;

#[derive(Debug, Clone, Copy, PartialEq, Default)]
pub struct Rect {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
}

impl Rect {
    pub fn contains(&self, x: f64, y: f64) -> bool {
        x >= self.x && x < self.x + self.w && y >= self.y && y < self.y + self.h
    }
    fn center(&self) -> (f64, f64) {
        (self.x + self.w / 2.0, self.y + self.h / 2.0)
    }
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Screen {
    pub frame: Rect,
    /// Без строки меню и Dock.
    pub visible: Rect,
    /// Высота выреза.
    pub notch: f64,
}

/// Прямоугольник плашки на мониторе. Шире монитора не бывает.
pub fn top_center(screen: &Screen, w: f64, h: f64) -> Rect {
    let f = screen.frame;
    let top = f.y + f.h;
    let menu_bar = top - (screen.visible.y + screen.visible.h);
    let inset = menu_bar.max(screen.notch).max(MENU_BAR_MIN);
    let w = w.min(f.w - 2.0 * GAP);
    Rect { x: (f.x + (f.w - w) / 2.0).round(), y: (top - inset - GAP - h).round(), w, h }
}

/// Монитор с окном созвона; окна не нашли: монитор с указателем; и его нет: первый.
pub fn pick_screen(screens: &[Screen], call_window: Option<Rect>, mouse: (f64, f64)) -> Option<Screen> {
    let at = |(x, y): (f64, f64)| screens.iter().find(|s| s.frame.contains(x, y)).copied();
    call_window.and_then(|r| at(r.center())).or_else(|| at(mouse)).or_else(|| screens.first().copied())
}

/// Окна система отдаёт от верхнего левого угла главного монитора.
pub fn flip(r: Rect, main_height: f64) -> Rect {
    Rect { y: main_height - r.y - r.h, ..r }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LAPTOP: Screen = Screen {
        frame: Rect { x: 0.0, y: 0.0, w: 1512.0, h: 982.0 },
        visible: Rect { x: 0.0, y: 70.0, w: 1512.0, h: 874.0 },
        notch: 38.0,
    };
    const RIGHT: Screen = Screen {
        frame: Rect { x: 1512.0, y: -98.0, w: 1920.0, h: 1080.0 },
        visible: Rect { x: 1512.0, y: -98.0, w: 1920.0, h: 1055.0 },
        notch: 0.0,
    };

    #[test]
    fn below_the_menu_bar_and_the_notch() {
        let r = top_center(&LAPTOP, 460.0, 64.0);
        assert_eq!(r, Rect { x: 526.0, y: 982.0 - 38.0 - 8.0 - 64.0, w: 460.0, h: 64.0 });
    }

    #[test]
    fn full_screen_keeps_the_place_of_the_hidden_menu_bar() {
        // В полном экране видимая область равна всему монитору
        let notch = Screen { visible: LAPTOP.frame, ..LAPTOP };
        assert_eq!(top_center(&notch, 460.0, 64.0).y, 982.0 - 38.0 - 8.0 - 64.0);
        let plain = Screen { visible: RIGHT.frame, ..RIGHT };
        assert_eq!(top_center(&plain, 460.0, 64.0).y, 982.0 - 24.0 - 8.0 - 64.0);
    }

    #[test]
    fn goes_to_the_screen_of_the_call() {
        let zoom = flip(Rect { x: 1700.0, y: 100.0, w: 900.0, h: 600.0 }, 982.0);
        assert_eq!(pick_screen(&[LAPTOP, RIGHT], Some(zoom), (10.0, 10.0)), Some(RIGHT));
    }

    #[test]
    fn without_a_window_follows_the_pointer_then_the_first_screen() {
        assert_eq!(pick_screen(&[LAPTOP, RIGHT], None, (2000.0, 500.0)), Some(RIGHT));
        assert_eq!(pick_screen(&[LAPTOP, RIGHT], None, (-500.0, 5000.0)), Some(LAPTOP));
        assert_eq!(pick_screen(&[], None, (0.0, 0.0)), None);
    }

    #[test]
    fn never_wider_than_the_screen() {
        let small = Screen { frame: Rect { x: 0.0, y: 0.0, w: 400.0, h: 300.0 }, visible: Rect { x: 0.0, y: 0.0, w: 400.0, h: 276.0 }, notch: 0.0 };
        let r = top_center(&small, 460.0, 64.0);
        assert_eq!((r.x, r.w), (8.0, 384.0));
    }
}
