// SPDX-License-Identifier: GPL-2.0-only

use std::fs;
use std::io;
use std::path::{Path, PathBuf};
use std::thread;
use std::time::Duration;

/// Version reported by OMCI and OAM when the corresponding UCI value is unset.
pub const DEFAULT_IDENTITY_VERSION: &[u8] = b"V2.0";

/// `EBUSY` as the kernel reports it when a sysfs store cannot take the lock.
const EBUSY: i32 = 16;

/// The driver answers `-EBUSY` instead of blocking while it reconfigures a
/// line, so a single read can catch the lock held. Retry briefly rather than
/// aborting the OMCI/OAM agents over a transient window.
const BUSY_RETRIES: usize = 3;
const BUSY_RETRY_DELAY: Duration = Duration::from_millis(100);

/// ARPHRD_NONE control interfaces reference their PON netdev through iflink; OAM uses the parent MAC.
pub fn parent_interface_mac(interface: &str) -> io::Result<[u8; 6]> {
    let path = parent_interface_path(interface)?;

    parse_mac(&read_trimmed(path.join("address"))?)
}

pub fn parent_xpon_attribute(interface: &str, attribute: &str) -> io::Result<Option<PathBuf>> {
    let path = parent_interface_path(interface)?
        .join("xpon")
        .join(attribute);

    Ok(path.is_file().then_some(path))
}

/// A user-supplied vendor ID is four printable ASCII bytes.
pub fn vendor_id_override(value: Option<&str>) -> Option<Vec<u8>> {
    value
        .filter(|value| value.len() == 4 && value.bytes().all(|byte| (0x20..=0x7e).contains(&byte)))
        .map(|value| value.as_bytes().to_vec())
}

/// The serial number a PON line registers with, when the driver exposes one.
pub fn active_serial(interface: &str) -> io::Result<Option<[u8; 8]>> {
    let Some(path) = parent_xpon_attribute(interface, "active_serial_number")? else {
        return Ok(None);
    };

    serial_from_attribute(&path)
}

/// Read a serial-number attribute file.
///
/// The driver publishes either the eight bytes in hexadecimal or `none` while
/// no serial number is set.
pub fn serial_from_attribute(path: &Path) -> io::Result<Option<[u8; 8]>> {
    let text = read_trimmed(path)?;
    if text == "none" {
        return Ok(None);
    }

    let bytes = decode_hex(&text).ok_or_else(|| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "active PON serial number is not hexadecimal",
        )
    })?;

    bytes.try_into().map(Some).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            "active PON serial number is not eight bytes",
        )
    })
}

fn decode_hex(input: &str) -> Option<Vec<u8>> {
    let bytes = input.as_bytes();
    if bytes.len() % 2 != 0 {
        return None;
    }

    let mut output = Vec::with_capacity(bytes.len() / 2);
    for pair in bytes.chunks_exact(2) {
        let high = hex_nibble(pair[0])?;
        let low = hex_nibble(pair[1])?;
        output.push((high << 4) | low);
    }
    Some(output)
}

fn hex_nibble(byte: u8) -> Option<u8> {
    match byte {
        b'0'..=b'9' => Some(byte - b'0'),
        b'a'..=b'f' => Some(byte - b'a' + 10),
        b'A'..=b'F' => Some(byte - b'A' + 10),
        _ => None,
    }
}

fn parent_interface_path(interface: &str) -> io::Result<PathBuf> {
    let iflink = read_trimmed(format!("/sys/class/net/{interface}/iflink"))?;

    for entry in fs::read_dir("/sys/class/net")? {
        let entry = entry?;
        let ifindex = match read_trimmed(entry.path().join("ifindex")) {
            Ok(value) => value,
            Err(_) => continue,
        };
        if ifindex == iflink {
            return Ok(entry.path());
        }
    }

    Err(io::Error::new(
        io::ErrorKind::NotFound,
        format!("parent interface for {interface} was not found"),
    ))
}

fn read_trimmed(path: impl AsRef<Path>) -> io::Result<String> {
    let path = path.as_ref();
    let mut attempt = 0;

    loop {
        match fs::read_to_string(path) {
            Err(error) if error.raw_os_error() == Some(EBUSY) && attempt < BUSY_RETRIES => {
                attempt += 1;
                thread::sleep(BUSY_RETRY_DELAY);
            }
            result => return result.map(|text| text.trim().to_owned()),
        }
    }
}

fn parse_mac(value: &str) -> io::Result<[u8; 6]> {
    let mut mac = [0u8; 6];
    let fields: Vec<&str> = value.split(':').collect();
    if fields.len() != mac.len() {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "invalid MAC address",
        ));
    }
    for (destination, field) in mac.iter_mut().zip(fields) {
        *destination = u8::from_str_radix(field, 16)
            .map_err(|_| io::Error::new(io::ErrorKind::InvalidData, "invalid MAC address"))?;
    }
    Ok(mac)
}
