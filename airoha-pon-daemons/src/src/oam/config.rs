// SPDX-License-Identifier: GPL-2.0-only

use std::io;

use crate::config::{LoidPadding, Section};
use crate::runtime::DEFAULT_IDENTITY_VERSION;

/// Vendor code reported while the serial number is not known yet.
///
/// An unset vendor ID follows the serial number this ONU registers with.
const VENDOR_ID_FALLBACK: &[u8] = b"ZTEG";

#[derive(Clone, Debug)]
pub struct OamConfig {
    pub operator: String,
    pub ctc_oui: [u8; 3],
    pub ctc_versions: Vec<u8>,
    pub ctc_identity_38: bool,
    /// Resolved vendor ID reported over OAM.
    pub vendor_id: Vec<u8>,
    vendor_id_override: Option<Vec<u8>>,
    pub model: Vec<u8>,
    pub equipment_id: Vec<u8>,
    pub hardware_version: Vec<u8>,
    pub software_version: Vec<u8>,
    pub firmware_version: Vec<u8>,
    pub chipset_id: [u8; 8],
    pub loid: Vec<u8>,
    pub(crate) loid_padding: LoidPadding,
    pub loid_password: Vec<u8>,
    pub active_serial_number: Option<[u8; 8]>,
}

impl Default for OamConfig {
    fn default() -> Self {
        Self {
            operator: "ctc".to_owned(),
            ctc_oui: [0x11, 0x11, 0x11],
            ctc_versions: vec![0x21, 0x30],
            ctc_identity_38: false,
            vendor_id: Vec::new(),
            vendor_id_override: None,
            model: b"AN75".to_vec(),
            equipment_id: b"AN75".to_vec(),
            hardware_version: DEFAULT_IDENTITY_VERSION.to_vec(),
            software_version: DEFAULT_IDENTITY_VERSION.to_vec(),
            firmware_version: DEFAULT_IDENTITY_VERSION.to_vec(),
            chipset_id: [0x00, 0x00, 0x75, 0x81, 0x00, 0x00, 0x00, 0x00],
            loid: Vec::new(),
            loid_padding: LoidPadding::Leading,
            loid_password: Vec::new(),
            active_serial_number: None,
        }
    }
}

impl OamConfig {
    /// Resolve the vendor from the line serial and use V2.0 for unset versions.
    pub fn resolve_identity(&mut self, serial: Option<&[u8; 8]>) {
        self.vendor_id = self
            .vendor_id_override
            .clone()
            .or_else(|| serial.map(|serial| serial[..4].to_vec()))
            .unwrap_or_else(|| VENDOR_ID_FALLBACK.to_vec());

        for version in [
            &mut self.hardware_version,
            &mut self.software_version,
            &mut self.firmware_version,
        ] {
            if version.is_empty() {
                *version = DEFAULT_IDENTITY_VERSION.to_vec();
            }
        }
    }

    pub fn from_section(section: &Section) -> io::Result<Self> {
        let mut config = Self::default();
        config.ctc_identity_38 = section.option("ctc_identity_38") == Some("1");
        config.loid_padding = LoidPadding::from_section(section, config.loid_padding);
        config.vendor_id_override = crate::runtime::vendor_id_override(section.option("vendor_id"));

        if let Some(value) = section.option("operator").filter(|value| !value.is_empty()) {
            config.operator = value.to_owned();
        }
        if config.ctc_enabled() {
            if let Some(value) = section.option("ctc_oui").filter(|value| !value.is_empty()) {
                config.ctc_oui = parse_oui(value.as_bytes())?;
            }
            if let Some(value) = section
                .option("ctc_versions")
                .filter(|value| !value.is_empty())
            {
                config.ctc_versions = parse_versions(value.as_bytes())?;
            }
        }
        for (name, destination) in [
            ("model", &mut config.model),
            ("equipment_id", &mut config.equipment_id),
            ("hardware_version", &mut config.hardware_version),
            ("software_version", &mut config.software_version),
            ("firmware_version", &mut config.firmware_version),
            ("loid", &mut config.loid),
            ("loid_password", &mut config.loid_password),
        ] {
            if let Some(value) = section.option(name).filter(|value| !value.is_empty()) {
                *destination = value.as_bytes().to_vec();
            }
        }
        if let Some(value) = section
            .option("chipset_id")
            .filter(|value| !value.is_empty())
        {
            config.chipset_id = parse_hex_array(value.as_bytes(), "chipset_id")?;
        }

        config.validate()?;
        Ok(config)
    }

    fn validate(&self) -> io::Result<()> {
        if self.operator != "ieee" && self.operator != "ctc" {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "operator must be ieee or ctc",
            ));
        }
        if self.ctc_enabled() && self.ctc_versions.is_empty() {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "ctc_versions is empty",
            ));
        }
        Ok(())
    }

    pub fn ctc_enabled(&self) -> bool {
        self.operator == "ctc"
    }

    /// Preserve the deployed 8-byte response unless composite identity is enabled.
    pub fn onu_information(&self, source_mac: [u8; 6]) -> Vec<u8> {
        if !self.ctc_identity_38 {
            return self.onu_serial(source_mac).to_vec();
        }

        let mut information = Vec::with_capacity(38);
        information.extend_from_slice(&fixed_width(&self.vendor_id, 4));
        information.extend_from_slice(&fixed_width(&self.model, 4));
        information.extend_from_slice(&source_mac);
        information.extend_from_slice(&fixed_width(&self.hardware_version, 8));
        information.extend_from_slice(&fixed_width(&self.software_version, 16));
        information
    }

    /// The compatibility switch never changes the active registration serial.
    pub fn onu_serial(&self, source_mac: [u8; 6]) -> [u8; 8] {
        if let Some(serial) = self.active_serial_number {
            return serial;
        }

        let mut serial = [0u8; 8];
        let vendor = if self.vendor_id.is_empty() {
            self.vendor_id_override
                .clone()
                .unwrap_or_else(|| VENDOR_ID_FALLBACK.to_vec())
        } else {
            self.vendor_id.clone()
        };
        serial[..4].copy_from_slice(&fixed_width(&vendor, 4));
        serial[4..].copy_from_slice(&source_mac[2..]);
        serial
    }
}

pub fn fixed_width(value: &[u8], width: usize) -> Vec<u8> {
    let mut output = vec![0; width];
    let copied = value.len().min(width);
    output[..copied].copy_from_slice(&value[..copied]);
    output
}

fn string_value(value: &[u8], key: &str) -> io::Result<String> {
    String::from_utf8(value.to_vec()).map_err(|_| {
        io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{key} is not valid UTF-8"),
        )
    })
}

fn parse_oui(value: &[u8]) -> io::Result<[u8; 3]> {
    parse_hex_array(value, "ctc_oui")
}

fn parse_hex_array<const N: usize>(value: &[u8], key: &str) -> io::Result<[u8; N]> {
    let text = string_value(value, key)?;
    let text = text.trim_start_matches("0x");
    if text.len() != N * 2 {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            format!("{key} must contain {} hexadecimal digits", N * 2),
        ));
    }

    let mut output = [0u8; N];
    for (index, destination) in output.iter_mut().enumerate() {
        *destination = u8::from_str_radix(&text[index * 2..index * 2 + 2], 16).map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                format!("{key} contains a non-hex digit"),
            )
        })?;
    }
    Ok(output)
}

fn parse_versions(value: &[u8]) -> io::Result<Vec<u8>> {
    let text = string_value(value, "ctc_versions")?;
    let mut versions = Vec::new();
    for field in text.split(|character: char| character.is_ascii_whitespace() || character == ',') {
        if field.is_empty() {
            continue;
        }
        let field = field.trim_start_matches("0x");
        let version = u8::from_str_radix(field, 16).map_err(|_| {
            io::Error::new(
                io::ErrorKind::InvalidData,
                "ctc_versions contains a non-hex value",
            )
        })?;
        if !versions.contains(&version) {
            versions.push(version);
        }
    }
    Ok(versions)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::PonConfig;

    #[test]
    fn chipset_id_uses_network_byte_order() {
        assert_eq!(
            parse_hex_array::<8>(b"01f2cce4010c060e", "chipset_id").unwrap(),
            [0x01, 0xf2, 0xcc, 0xe4, 0x01, 0x0c, 0x06, 0x0e]
        );
    }

    #[test]
    fn chipset_id_requires_eight_bytes() {
        assert!(parse_hex_array::<8>(b"7581", "chipset_id").is_err());
        assert!(parse_hex_array::<8>(b"01f2cce4010c06zz", "chipset_id").is_err());
    }

    #[test]
    fn empty_uci_versions_default_to_v2_0() {
        let config = PonConfig::parse(
            "config oam 'line0_oam'\n\
             \toption line 'line0'\n\
             \toption vendor_id ''\n\
             \toption hardware_version ''\n\
             \toption software_version ''\n\
             \toption firmware_version ''\n\
             \toption chipset_id ''\n",
        )
        .unwrap();
        let mut oam =
            OamConfig::from_section(config.linked_section("oam", "line0").unwrap()).unwrap();

        assert_eq!(oam.chipset_id, [0x00, 0x00, 0x75, 0x81, 0, 0, 0, 0]);
        assert!(oam.vendor_id.is_empty());

        oam.resolve_identity(Some(b"GTKM\x12\x34\x56\x78"));

        assert_eq!(oam.vendor_id, b"GTKM");
        assert_eq!(oam.hardware_version, b"V2.0");
        assert_eq!(oam.software_version, b"V2.0");
        assert_eq!(oam.firmware_version, b"V2.0");
    }

    #[test]
    fn configured_vendor_id_and_versions_take_precedence() {
        let config = PonConfig::parse(
            "config oam 'line0_oam'\n\
             \toption line 'line0'\n\
             \toption vendor_id 'ABCD'\n\
             \toption hardware_version 'V1.0'\n\
             \toption software_version 'V1.0.0'\n\
             \toption firmware_version 'V1.0.0'\n",
        )
        .unwrap();
        let mut oam =
            OamConfig::from_section(config.linked_section("oam", "line0").unwrap()).unwrap();

        oam.resolve_identity(Some(b"GTKM\x12\x34\x56\x78"));

        assert_eq!(oam.vendor_id, b"ABCD");
        assert_eq!(oam.hardware_version, b"V1.0");
        assert_eq!(oam.software_version, b"V1.0.0");
        assert_eq!(oam.firmware_version, b"V1.0.0");
    }

    #[test]
    fn a_line_without_a_serial_number_keeps_the_vendor_placeholder() {
        let mut oam = OamConfig::default();

        oam.resolve_identity(None);

        assert_eq!(oam.vendor_id, VENDOR_ID_FALLBACK);
        assert_eq!(oam.hardware_version, b"V2.0");
        assert_eq!(oam.software_version, b"V2.0");
        assert_eq!(oam.firmware_version, b"V2.0");
    }

    #[test]
    fn a_late_serial_number_still_names_the_vendor() {
        // The identity is adopted again when the driver latches the serial
        // number at line open, so the placeholder must not stick.
        let mut oam = OamConfig::default();

        oam.resolve_identity(None);
        assert_eq!(oam.vendor_id, VENDOR_ID_FALLBACK);

        oam.resolve_identity(Some(b"GTKM\x10\x50\x2e\x88"));

        assert_eq!(oam.vendor_id, b"GTKM");
        oam.ctc_identity_38 = true;
        assert_eq!(&oam.onu_information([0; 6])[..4], b"GTKM");
    }

    #[test]
    fn composite_identity_requires_explicit_opt_in() {
        for (suffix, enabled) in [
            ("", false),
            ("\toption ctc_identity_38 ''\n", false),
            ("\toption ctc_identity_38 '0'\n", false),
            ("\toption ctc_identity_38 '1'\n", true),
        ] {
            let uci = PonConfig::parse(&format!("config oam 'test'\n{suffix}")).unwrap();
            let mut config = OamConfig::from_section(uci.section("test", "oam").unwrap()).unwrap();
            let serial = *b"HWTC1234";
            config.active_serial_number = Some(serial);
            config.resolve_identity(Some(&serial));
            assert_eq!(config.ctc_identity_38, enabled);
            assert_eq!(config.onu_information([0; 6]).len(), if enabled { 38 } else { 8 });
            if !enabled {
                assert_eq!(config.onu_information([0; 6]), b"HWTC1234");
            }
        }
    }

    #[test]
    fn composite_identity_bounds_each_field_without_changing_registration_serial() {
        let mut config = OamConfig::default();
        config.active_serial_number = Some(*b"HWTC1234");
        config.vendor_id = b"ABCDextra".to_vec();
        config.model = b"MODEL".to_vec();
        config.hardware_version = b"123456789".to_vec();
        config.software_version = b"1234567890abcdefextra".to_vec();
        let mac = [2, 3, 4, 5, 6, 7];

        assert_eq!(config.onu_information(mac), b"HWTC1234");
        config.ctc_identity_38 = true;
        let mut expected = b"ABCDMODE".to_vec();
        expected.extend_from_slice(&mac);
        expected.extend_from_slice(b"123456781234567890abcdef");
        assert_eq!(config.onu_information(mac), expected);
        assert_eq!(config.onu_serial(mac), *b"HWTC1234");
        config.ctc_identity_38 = false;
        assert_eq!(config.onu_information(mac), b"HWTC1234");
        assert_eq!(config.active_serial_number, Some(*b"HWTC1234"));
    }

    #[test]
    fn ieee_mode_ignores_ctc_parameters() {
        let config = PonConfig::parse(
            "config oam 'line0_oam'\n\
             \toption line 'line0'\n\
             \toption operator 'ieee'\n\
             \toption ctc_oui 'invalid'\n\
             \toption ctc_versions 'invalid'\n",
        )
        .unwrap();
        let oam = OamConfig::from_section(config.linked_section("oam", "line0").unwrap()).unwrap();

        assert!(!oam.ctc_enabled());
        assert_eq!(oam.ctc_oui, OamConfig::default().ctc_oui);
        assert_eq!(oam.ctc_versions, OamConfig::default().ctc_versions);
    }

    #[test]
    fn onu_serial_uses_active_line_identity_even_with_vendor_override() {
        let mut config = OamConfig::default();
        config.active_serial_number = Some(*b"HWTC1234");
        config.vendor_id = b"GEMK".to_vec();

        let mac = [0x02, 0x11, 0x22, 0x33, 0x44, 0x55];
        assert_eq!(config.onu_serial(mac), *b"HWTC1234");
    }

    #[test]
    fn onu_serial_falls_back_to_vendor_and_mac() {
        let mut config = OamConfig::default();
        let mac = [0x02, 0x11, 0x22, 0x33, 0x44, 0x55];

        assert_eq!(config.onu_serial(mac), *b"ZTEG\x22\x33\x44\x55");

        config.vendor_id = b"GEMK".to_vec();
        assert_eq!(config.onu_serial(mac), *b"GEMK\x22\x33\x44\x55");
    }
}
