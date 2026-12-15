//! Bounded, single-client codec. No IndexedDB code or JS callbacks inside Wasm.
use lz4_flex::block::{compress_into, decompress_into, get_maximum_output_size};
use std::cell::RefCell;
const LIMIT: usize = 16 << 20;
const HEADER: usize = 12;
const MAGIC: &[u8; 3] = b"QS\x01";

#[derive(Default)]
struct Buffers {
    input: Vec<u8>,
    output: Vec<u8>,
    sample: Vec<u8>,
    raw: bool,
}
thread_local! { static STATE: RefCell<Buffers> = RefCell::default(); }

// Adler-32 detects accidental damage. It is not an authentication scheme.
fn checksum(input: &[u8]) -> u32 {
    let (mut a, mut b) = (1u32, 0u32);
    for chunk in input.chunks(5552) {
        for &x in chunk {
            a += u32::from(x);
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    b << 16 | a
}

// Avoid allocating a worst-case compression buffer for large random payloads.
// A false negative affects storage size only. All data stays recoverable.
fn compressible(input: &[u8], sample: &mut Vec<u8>) -> bool {
    if input.len() < 512 {
        return false;
    }
    if input.len() < 65536 {
        return true;
    }
    const N: usize = 4096;
    sample.resize(get_maximum_output_size(N), 0);
    let last = input.len() - N;
    [0, last / 2, last]
        .iter()
        .any(|&i| matches!(compress_into(&input[i..i+N], sample), Ok(n) if n < N - N / 32))
}

fn encode(src: &[u8], out: &mut Vec<u8>, sample: &mut Vec<u8>) -> Option<usize> {
    if src.len() > LIMIT {
        return None;
    }
    let block = compressible(src, sample);
    let size = if block {
        get_maximum_output_size(src.len())
    } else {
        src.len()
    };
    if out.len() < HEADER + size {
        out.resize(HEADER + size, 0);
    }
    let compressed = if block {
        compress_into(src, &mut out[HEADER..])
            .ok()
            .filter(|&n| n < src.len())
    } else {
        None
    };
    out[..3].copy_from_slice(MAGIC);
    out[3] = u8::from(compressed.is_some());
    out[4..8].copy_from_slice(&(src.len() as u32).to_le_bytes());
    out[8..12].copy_from_slice(&checksum(src).to_le_bytes());
    if compressed.is_none() {
        out[HEADER..HEADER + src.len()].copy_from_slice(src);
    }
    Some(HEADER + compressed.unwrap_or(src.len()))
}

fn decode(src: &[u8], out: &mut Vec<u8>) -> Option<usize> {
    if src.len() < HEADER || &src[..3] != MAGIC {
        return None;
    }
    let len = u32::from_le_bytes(src[4..8].try_into().ok()?) as usize;
    if len > LIMIT {
        return None;
    }
    let block = &src[HEADER..];
    if !matches!(src[3], 0 | 1)
        || (src[3] == 0 && block.len() != len)
        || (src[3] == 1 && block.len() >= len)
    {
        return None;
    }
    if out.len() < len {
        out.resize(len, 0);
    }
    let dst = &mut out[..len];
    match src[3] {
        0 if block.len() == len => dst.copy_from_slice(block),
        1 if block.len() < len && decompress_into(block, dst).ok()? == len => (),
        _ => return None,
    }
    (checksum(dst).to_le_bytes() == src[8..12]).then_some(len)
}

#[no_mangle]
pub extern "C" fn reserve(n: usize) -> *mut u8 {
    if n > LIMIT + HEADER {
        return std::ptr::null_mut();
    }
    STATE.with(|state| {
        let mut state = state.borrow_mut();
        if state.input.len() < n {
            state.input.resize(n, 0);
        }
        state.input.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn transform(op: u32, len: usize) -> i32 {
    STATE.with(|state| {
        let Buffers {
            input,
            output,
            sample,
            raw,
        } = &mut *state.borrow_mut();
        if len > input.len() {
            return -1;
        }
        let src = &input[..len];
        // Uncompressed frames are already in our private input memory. The
        // JS caller copies out once or decodes directly from this view.
        *raw = op == 1 && len >= HEADER && src[3] == 0;
        if *raw {
            let data = &src[HEADER..];
            return if &src[..3] == MAGIC
                && data.len() <= LIMIT
                && (data.len() as u32).to_le_bytes() == src[4..8]
                && checksum(data).to_le_bytes() == src[8..12]
            {
                data.len() as i32
            } else {
                -1
            };
        }
        let bytes = match op {
            0 => encode(src, output, sample),
            1 => decode(src, output),
            _ => None,
        };
        bytes.map_or(-1, |n| n as i32)
    })
}

#[no_mangle]
pub extern "C" fn output() -> *const u8 {
    STATE.with(|s| {
        let state = s.borrow();
        if state.raw {
            state.input[HEADER..].as_ptr()
        } else {
            state.output.as_ptr()
        }
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn round_trip_and_corruption() {
        let mut state = Buffers::default();
        let mut decoded = Vec::new();
        for len in [0, 1, 511, 512, 4096, 65536, 101, 80000] {
            let data = vec![42; len];
            let n = encode(&data, &mut state.output, &mut state.sample).unwrap();
            let frame = &mut state.output[..n];
            assert_eq!(frame[3], u8::from(len >= 512));
            assert_eq!(decode(frame, &mut decoded), Some(len));
            assert_eq!(&decoded[..len], data);
            assert_eq!(decode(&frame[..n - 1], &mut decoded), None);
            frame[8] ^= 1;
            assert_eq!(decode(frame, &mut decoded), None);
        }
    }
    #[test]
    fn rejects_unknown_or_oversized() {
        let mut frame = *b"QS\x01\0\0\0\0\0\x01\0\0\0";
        let mut dst = Vec::new();
        frame[3] = 2;
        assert_eq!(decode(&frame, &mut dst), None);
        frame[3] = 1;
        frame[4..8].copy_from_slice(&u32::MAX.to_le_bytes());
        assert_eq!(decode(&frame, &mut dst), None);
        assert!(dst.is_empty());
        assert!(reserve(LIMIT + HEADER + 1).is_null());
    }
}
