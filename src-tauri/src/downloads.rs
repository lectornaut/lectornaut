use tauri::{command, Runtime, WebviewWindow};
use reqwest::Url;
use tokio::io::AsyncWriteExt;

async fn remove_partial_download(target_path: &str) {
    let _ = tokio::fs::remove_file(target_path).await;
}

#[command]
pub async fn download_url_to_path<R: Runtime>(
    window: WebviewWindow<R>,
    url: String,
    target_path: String,
) -> Result<(), String> {
    // Chat pop-outs render untrusted content; only the app windows may write files.
    if !matches!(window.label(), "main" | "file") {
        return Err("Downloads are not available from this window".into());
    }

    let parsed_url = Url::parse(&url).map_err(|error| format!("Invalid download URL: {error}"))?;

    // Attachments are Firebase Storage download URLs only.
    if parsed_url.scheme() != "https"
        || !matches!(
            parsed_url.host_str(),
            Some("firebasestorage.googleapis.com" | "storage.googleapis.com")
        )
    {
        return Err("Unsupported download URL".into());
    }

    // The path comes from the native save dialog, which always returns absolute paths.
    if !std::path::Path::new(&target_path).is_absolute() {
        return Err("Download target must be an absolute path".into());
    }

    let mut response = reqwest::Client::new()
        .get(parsed_url)
        .send()
        .await
        .map_err(|error| format!("Failed to download file: {error}"))?;

    let status = response.status();
    if !status.is_success() {
        return Err(format!("Download failed with status {status}"));
    }

    let mut file = tokio::fs::File::create(&target_path)
        .await
        .map_err(|error| format!("Failed to save file: {error}"))?;

    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| format!("Failed to read downloaded file: {error}"))?
    {
        if let Err(error) = file.write_all(&chunk).await {
            remove_partial_download(&target_path).await;
            return Err(format!("Failed to save file: {error}"));
        }
    }

    if let Err(error) = file.flush().await {
        remove_partial_download(&target_path).await;
        return Err(format!("Failed to finalize file: {error}"));
    }

    Ok(())
}
