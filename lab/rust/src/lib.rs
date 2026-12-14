//! Laboratory ABI for one synchronous caller per WebAssembly instance.
//! Only use with test fixtures. The bytes never enter the public storage format.
use std::cell::RefCell;

const MAX: usize = 16 * 1024 * 1024;
#[derive(Default)]
struct Buffers {
    input: Vec<u8>,
    output: Vec<u8>,
}
thread_local! {static STATE: RefCell<Buffers> = RefCell::default();}

// JS must obtain a fresh view after every call that might grow linear memory.
#[no_mangle]
pub extern "C" fn reserve(len: usize) -> *mut u8 {
    if len > MAX {
        return std::ptr::null_mut();
    }
    STATE.with(|s| {
        let mut b = s.borrow_mut();
        b.input.resize(len, 0);
        b.input.as_mut_ptr()
    })
}

#[no_mangle]
pub extern "C" fn output() -> *const u8 {
    STATE.with(|s| s.borrow().output.as_ptr())
}

#[no_mangle]
pub extern "C" fn transform(op: u32, raw: usize) -> i32 {
    if raw > MAX {
        return -1;
    }
    STATE.with(|s| {
        let mut b = s.borrow_mut();
        let Buffers { input, output } = &mut *b;
        match convert(op, input, output, raw) {
            Some(n) if n <= MAX && (op % 2 == 0 || n == raw) => n as i32,
            _ => -1,
        }
    })
}

fn convert(op: u32, input: &[u8], out: &mut Vec<u8>, raw: usize) -> Option<usize> {
    match op {
        #[cfg(feature = "lz4")]
        0 => {
            out.resize(lz4_flex::block::get_maximum_output_size(input.len()), 0);
            lz4_flex::block::compress_into(input, out).ok()
        }
        #[cfg(feature = "lz4")]
        1 => {
            out.resize(raw, 0);
            lz4_flex::block::decompress_into(input, out).ok()
        }
        #[cfg(feature = "zstd")]
        2 => {
            out.resize(zstd_safe::compress_bound(input.len()), 0);
            zstd_safe::compress(out.as_mut_slice(), input, 1).ok()
        }
        #[cfg(feature = "zstd")]
        3 => {
            out.resize(raw, 0);
            zstd_safe::decompress(out.as_mut_slice(), input).ok()
        }
        #[cfg(feature = "msgpack")]
        4 => {
            let value: serde_json::Value = serde_json::from_slice(input).ok()?;
            out.clear();
            rmp_serde::encode::write_named(out, &value).ok()?;
            Some(out.len())
        }
        #[cfg(feature = "msgpack")]
        5 => {
            let value: serde_json::Value = rmp_serde::from_slice(input).ok()?;
            out.clear();
            serde_json::to_writer(&mut *out, &value).ok()?;
            if out.len() != raw {
                return None;
            }
            Some(out.len())
        }
        _ => None,
    }
}
