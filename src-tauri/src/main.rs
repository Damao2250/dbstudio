// Prevents additional console window on Windows in release, DO NOT REMOVE!!
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    // 先判断是不是命令列调用：是就直接跑完退出，不启动窗口
    let args: Vec<String> = std::env::args().skip(1).collect();
    if dbstudio_lib::cli::is_cli_invocation(&args) {
        std::process::exit(dbstudio_lib::cli::run(&args));
    }
    dbstudio_lib::run()
}
