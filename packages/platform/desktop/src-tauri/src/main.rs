// Windows 发布版不弹控制台窗口。
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    cheersai_note_desktop_lib::run()
}
