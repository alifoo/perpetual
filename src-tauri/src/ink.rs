//! Handwriting recognition for the ink page. The page sends one row of handwriting as a PNG
//! (dark strokes on white) and gets the text back. On macOS this is Apple's Vision framework:
//! on the computer, offline, in well under a second. Other systems answer with an error for now.

/// What a row of handwriting says, and where each character of it is in the image
/// (pixels, from the top left), so the page can tell which strokes made which letter.
#[derive(serde::Serialize, Default)]
pub struct Reading {
    text: String,
    chars: Vec<CharBox>,
}

#[derive(serde::Serialize)]
pub struct CharBox {
    /// Index of the character in `text`, counted in characters (not bytes).
    i: usize,
    x: f64,
    y: f64,
    w: f64,
    h: f64,
}

#[tauri::command]
pub async fn ink_recognize(png_base64: String, languages: Vec<String>, words: Vec<String>) -> Result<Reading, String> {
    let png = decode_base64(&png_base64)?;
    // The first request of a launch loads the model and has failed once in testing; one retry covers it.
    tokio::task::spawn_blocking(move || recognize(&png, &languages, &words).or_else(|_| recognize(&png, &languages, &words)))
        .await
        .map_err(|e| e.to_string())?
}

/// Width and height from a PNG's header.
fn png_size(png: &[u8]) -> Option<(f64, f64)> {
    if png.len() < 24 || &png[1..4] != b"PNG" {
        return None;
    }
    let w = u32::from_be_bytes(png[16..20].try_into().ok()?);
    let h = u32::from_be_bytes(png[20..24].try_into().ok()?);
    Some((w as f64, h as f64))
}

#[cfg(target_os = "macos")]
fn recognize(png: &[u8], languages: &[String], words: &[String]) -> Result<Reading, String> {
    use objc2::rc::{autoreleasepool, Retained};
    use objc2::{msg_send, AnyThread};
    use objc2_foundation::{NSArray, NSData, NSDictionary, NSError, NSRange, NSString};
    use objc2_vision::{
        VNImageRequestHandler, VNRecognizeTextRequest, VNRectangleObservation, VNRequest, VNRequestTextRecognitionLevel,
    };

    let (img_w, img_h) = png_size(png).unwrap_or((1.0, 1.0));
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
        let mut out = Reading::default();
        let mut count = 0usize;
        let Some(results) = request.results() else { return Ok(out) };
        for obs in results.iter() {
            let candidates = obs.topCandidates(1);
            let Some(best) = candidates.firstObject() else { continue };
            let line = best.string().to_string();
            if line.trim().is_empty() {
                continue;
            }
            if !out.text.is_empty() {
                out.text.push(' ');
                count += 1;
            }
            let mut utf16 = 0usize;
            for ch in line.chars() {
                let len = ch.len_utf16();
                if !ch.is_whitespace() {
                    let range = NSRange::new(utf16, len);
                    // boundingBoxForRange:error: is not in the generated bindings.
                    let found: Result<Retained<VNRectangleObservation>, Retained<NSError>> =
                        unsafe { msg_send![&*best, boundingBoxForRange: range, error: _] };
                    if let Ok(rect) = found {
                        let b = unsafe { rect.boundingBox() };
                        out.chars.push(CharBox {
                            i: count,
                            x: b.origin.x * img_w,
                            y: (1.0 - b.origin.y - b.size.height) * img_h,
                            w: b.size.width * img_w,
                            h: b.size.height * img_h,
                        });
                    }
                }
                utf16 += len;
                count += 1;
                out.text.push(ch);
            }
        }
        Ok(out)
    })
}

#[cfg(not(target_os = "macos"))]
fn recognize(_png: &[u8], _languages: &[String], _words: &[String]) -> Result<Reading, String> {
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
            let words: Vec<String> = std::env::var("INK_WORDS").map(|w| w.split('|').map(String::from).collect()).unwrap_or_default();
            let r = super::recognize(&png, &["pt-BR".into(), "en-US".into()], &words).unwrap();
            println!("{expected:?} -> {:?} in {} ms", r.text, t.elapsed().as_millis());
            let chars: Vec<char> = r.text.chars().collect();
            for b in &r.chars {
                println!("   {:?} x {:.0}..{:.0} y {:.0}..{:.0}", chars[b.i], b.x, b.x + b.w, b.y, b.y + b.h);
            }
        }
    }
}
