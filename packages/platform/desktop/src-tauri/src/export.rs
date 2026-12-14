//! 导出（反馈：菜单一键导出 PDF / Word / HTML）。
//! HTML 直出；Word 用 HTML 包裹存 .doc（Office 可开）；PDF 在 macOS 用 cupsfilter
//! 从 HTML 转（系统自带），失败则回退提示。前端传入已渲染的 HTML 正文。

use std::{fs, path::PathBuf, process::Command};
use tauri::AppHandle;

fn write_file(path: &str, bytes: &[u8]) -> Result<(), String> {
    if let Some(parent) = PathBuf::from(path).parent() {
        let _ = fs::create_dir_all(parent);
    }
    fs::write(path, bytes).map_err(|_| "写入失败".to_string())
}

fn wrap_html(title: &str, body: &str) -> String {
    format!(
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>{title}</title>
<style>body{{max-width:760px;margin:40px auto;padding:0 20px;font-family:-apple-system,"PingFang SC",serif;line-height:1.75;color:#1f2328}}
h1,h2,h3{{line-height:1.35}} h2{{border-bottom:1px solid #e5e7eb;padding-bottom:4px}} pre{{background:#f6f8fa;padding:12px;border-radius:8px;overflow:auto}} code{{font-family:ui-monospace,monospace}} blockquote{{border-left:3px solid #1B4FE4;margin:0;padding-left:12px;color:#667085}}</style>
</head><body>{body}</body></html>"#
    )
}

#[tauri::command]
pub fn export_html(title: String, html: String, path: String) -> Result<(), String> {
    write_file(&path, wrap_html(&title, &html).as_bytes())
}

/// Word：用 HTML（.doc），Word/WPS 可正常打开并保留基本样式。
#[tauri::command]
pub fn export_word(title: String, html: String, path: String) -> Result<(), String> {
    let doc = format!("<html xmlns:w=\"urn:schemas-microsoft-com:office:word\"><head><meta charset=\"utf-8\"><title>{title}</title></head><body>{html}</body></html>");
    write_file(&path, doc.as_bytes())
}

/// PDF：macOS 用 cupsfilter 由 HTML 生成 PDF（系统内置）。
#[tauri::command]
pub fn export_pdf(
    _app: AppHandle,
    title: String,
    html: String,
    path: String,
) -> Result<(), String> {
    let tmp = std::env::temp_dir().join(format!("cheersai-export-{}.html", std::process::id()));
    fs::write(&tmp, wrap_html(&title, &html).as_bytes())
        .map_err(|_| "临时文件写入失败".to_string())?;
    #[cfg(target_os = "macos")]
    {
        let out = Command::new("cupsfilter").arg(&tmp).output();
        match out {
            Ok(o) if o.status.success() && !o.stdout.is_empty() => {
                write_file(&path, &o.stdout)?;
                let _ = fs::remove_file(&tmp);
                Ok(())
            }
            _ => {
                let _ = fs::remove_file(&tmp);
                write_file(&path, wrap_html(&title, &html).as_bytes())?;
                Err("PDF 生成失败：已导出 HTML 兜底，可用浏览器打印为 PDF".into())
            }
        }
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = fs::remove_file(&tmp);
        write_file(&path, wrap_html(&title, &html).as_bytes())?;
        Err("当前平台 PDF 生成不可用：已导出 HTML 兜底".into())
    }
}
