//! Handwriting recognition for the ink page. The page sends one row of handwriting as a PNG
//! (dark strokes on white) and gets the text back. On macOS this is Apple's Vision framework:
//! on the computer, offline, in well under a second. Other systems answer with an error for now.

#[tauri::command]
pub async fn ink_recognize(png_base64: String, languages: Vec<String>, words: Vec<String>) -> Result<String, String> {
    let png = decode_base64(&png_base64)?;
    // The first request of a launch loads the model and has failed once in testing; one retry covers it.
    tokio::task::spawn_blocking(move || recognize(&png, &languages, &words).or_else(|_| recognize(&png, &languages, &words)))
        .await
        .map_err(|e| e.to_string())?
}

#[cfg(target_os = "macos")]
fn recognize(png: &[u8], languages: &[String], words: &[String]) -> Result<String, String> {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::AnyThread;
    use objc2_foundation::{NSArray, NSData, NSDictionary, NSString};
    use objc2_vision::{VNImageRequestHandler, VNRecognizeTextRequest, VNRequest, VNRequestTextRecognitionLevel};

    autoreleasepool(|_| {
        let data = NSData::with_bytes(png);
        let handler = VNImageRequestHandler::initWithData_options(VNImageRequestHandler::alloc(), &data, &NSDictionary::new());
        let request = VNRecognizeTextRequest::new();
        request.setRecognitionLevel(VNRequestTextRecognitionLevel::Accurate);
        request.setUsesLanguageCorrection(true);
        if !languages.is_empty() {
            let langs: Vec<Retained<NSString>> = languages.iter().map(|l| NSString::from_str(l)).collect();
            request.setRecognitionLanguages(&NSArray::from_retained_slice(&langs));
        }
        if !words.is_empty() {
            let custom: Vec<Retained<NSString>> = words.iter().take(500).map(|w| NSString::from_str(w)).collect();
            request.setCustomWords(&NSArray::from_retained_slice(&custom));
        }
        let as_request: &VNRequest = &request;
        let requests = NSArray::from_slice(&[as_request]);
        handler.performRequests_error(&requests).map_err(|e| format!("Vision: {}", e.localizedDescription()))?;
        let mut parts = Vec::new();
        if let Some(results) = request.results() {
            for obs in results.iter() {
                let candidates = obs.topCandidates(1);
                if let Some(best) = candidates.firstObject() {
                    parts.push(best.string().to_string());
                }
            }
        }
        Ok(parts.join(" ").trim().to_string())
    })
}

#[cfg(not(target_os = "macos"))]
fn recognize(_png: &[u8], _languages: &[String], _words: &[String]) -> Result<String, String> {
    Err("Handwriting recognition works on macOS for now.".into())
}

fn decode_base64(s: &str) -> Result<Vec<u8>, String> {
    let s = s.split_once(',').map(|(_, b)| b).unwrap_or(s);
    let mut out = Vec::with_capacity(s.len() * 3 / 4);
    let mut buf = 0u32;
    let mut bits = 0;
    for c in s.bytes() {
        let v = match c {
            b'A'..=b'Z' => c - b'A',
            b'a'..=b'z' => c - b'a' + 26,
            b'0'..=b'9' => c - b'0' + 52,
            b'+' => 62,
            b'/' => 63,
            b'=' | b'\n' | b'\r' => continue,
            _ => return Err("The handwriting image is not valid base64.".into()),
        };
        buf = (buf << 6) | v as u32;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push((buf >> bits) as u8);
        }
    }
    Ok(out)
}

#[cfg(all(test, target_os = "macos"))]
mod tests {
    /// Reads the PNGs named in INK_SAMPLES (path=expected;...) and prints what Vision sees.
    #[test]
    fn recognizes_samples() {
        let Ok(list) = std::env::var("INK_SAMPLES") else { return };
        for item in list.split(';').filter(|s| !s.is_empty()) {
            let (path, expected) = item.split_once('=').unwrap();
            let png = std::fs::read(path).unwrap();
            let t = std::time::Instant::now();
            let text = super::recognize(&png, &["pt-BR".into(), "en-US".into()], &[]).unwrap();
            println!("{expected:?} -> {text:?} in {} ms", t.elapsed().as_millis());
        }
    }
}
