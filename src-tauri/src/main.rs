// Windows release build 不要跳出額外的 console 視窗
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    mywallet_lib::run()
}
