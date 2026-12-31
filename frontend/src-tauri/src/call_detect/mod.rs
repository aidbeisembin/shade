//! Shade замечает созвон и предлагает его записать. Запись не начинается сама никогда.
//!
//! - `signals`: чтение сигналов Mac (Core Audio и список «не засыпать»);
//! - `apps`: про какие программы спрашиваем;
//! - `engine`: когда спросить, когда уйти, когда замолчать. Чистая логика с тестами;
//! - `prefs`: ответы человека на диске (`calls.json`);
//! - `place`, `panel`: где встать плашке и само окно;
//! - `login_item`: «Открывать при входе»;
//! - `runtime`: связывает всё вместе, команды окна.

pub mod apps;
pub mod engine;
mod login_item;
mod panel;
mod place;
mod prefs;
pub mod runtime;
pub mod signals;
