// SPDX-License-Identifier: GPL-2.0-only

//! IEEE 802.3ah and CTC extension OAM state machines.

mod config;
mod control;
mod ctc;
mod frame;
mod ieee;
mod recovery;

use std::io;
use std::path::{Path, PathBuf};
use std::time::Duration;

use crate::runtime::{active_serial, parent_interface_mac, parent_xpon_attribute};
use crate::transport::{line_is_down, PacketSocket, PACKET_OUTGOING};

use self::control::{start_server, StatusHub};
use self::ctc::CtcSession;
use self::frame::{
    build, OamPdu, CODE_EVENT_NOTIFICATION, CODE_INFORMATION, CODE_LOOPBACK_CONTROL,
    CODE_ORGANIZATION_SPECIFIC, CODE_VARIABLE_REQUEST, FLAGS_STABLE,
};
use self::ieee::IeeeSession;
use self::recovery::{sync_service_ready, LinkMonitor};

const RECEIVE_BUFFER_LEN: usize = 2048;
const LINK_RECHECK_INTERVAL: Duration = Duration::from_secs(1);

pub use self::config::OamConfig;

pub fn run_agent(interface: &str, mut config: OamConfig, control_socket: &Path) -> io::Result<()> {
    let source_mac = parent_interface_mac(interface)?;
    /*
     * The default CTC response preserves the active registration serial.
     * The optional 38-byte response reports a separate vendor ID, model,
     * parent-interface MAC and HW/SW versions without changing that serial.
     */
    let serial = match active_serial(interface) {
        Ok(serial) => serial,
        Err(error) => {
            println!("Cannot read the active PON serial number: {error}");
            None
        }
    };
    config.active_serial_number = serial;
    let mut serial = serial;
    config.resolve_identity(serial.as_ref());
    println!(
        "OAM ONU information format: {} bytes",
        if config.ctc_identity_38 { 38 } else { 8 }
    );
    println!(
        "OAM identity: hardware_version={} software_version={} firmware_version={}",
        String::from_utf8_lossy(&config.hardware_version),
        String::from_utf8_lossy(&config.software_version),
        String::from_utf8_lossy(&config.firmware_version)
    );
    let socket = PacketSocket::open(interface)?;
    let service_ready = parent_xpon_attribute(interface, "service_ready")?;
    publish_service_ready(service_ready.as_deref(), false);
    let mut link = LinkMonitor::new(PathBuf::from(format!("/sys/class/net/{interface}")));
    let mut ieee = IeeeSession::new();
    let mut ctc = CtcSession::new();
    let status = StatusHub::new(
        interface,
        &config.operator,
        !config.loid.is_empty(),
        String::from_utf8_lossy(&config.loid).into_owned(),
        ctc.snapshot(),
    );
    let _control_server = start_server(control_socket, status.clone())?;
    let mut receive_buffer = [0u8; RECEIVE_BUFFER_LEN];

    println!(
        "OAM agent started: interface={} operator={} control_socket={}",
        interface,
        config.operator,
        control_socket.display()
    );

    loop {
        let readable = match socket.wait_readable(LINK_RECHECK_INTERVAL) {
            Ok(readable) => readable,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) => return Err(error),
        };
        if !socket.interface_present() {
            return Err(io::Error::new(
                io::ErrorKind::NotConnected,
                "OAM interface was removed or replaced; agent must reattach",
            ));
        }
        if link.refresh()? {
            // Carrier loss does not necessarily produce ENETDOWN on AF_PACKET.
            // Even a fast deregistration/reregistration needs fresh authentication.
            reset_sessions(&mut ieee, &mut ctc, &status);
            serial = None;
            config.active_serial_number = None;
            status.record_event(
                "line",
                "EPON registration changed; OAM sessions reset".to_owned(),
            );
        }
        publish_service_ready(
            service_ready.as_deref(),
            link.is_up() && ctc.snapshot().authentication == "accepted",
        );
        /*
         * The driver latches the registration identity when the line opens,
         * which can be after this agent starts: until the serial number is
         * there, the vendor code cannot be taken from it, so the identity is
         * adopted again as soon as it appears.
         */
        if serial.is_none() && link.is_up() {
            if let Ok(Some(found)) = active_serial(interface) {
                serial = Some(found);
                config.active_serial_number = serial;
                config.resolve_identity(serial.as_ref());
                println!(
                    "OAM identity: serial number latched, vendor_id={}",
                    String::from_utf8_lossy(&config.vendor_id)
                );
            }
        }
        if !readable {
            continue;
        }
        let received = match socket.receive(&mut receive_buffer) {
            Ok(frame) => frame,
            Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
            Err(error) if line_is_down(&error) && socket.interface_present() => {
                reset_sessions(&mut ieee, &mut ctc, &status);
                publish_service_ready(service_ready.as_deref(), false);
                status.record_event("line", "PON control netdev is down".to_owned());
                continue;
            }
            Err(error) => return Err(error),
        };
        if received.packet_type == PACKET_OUTGOING {
            continue;
        }

        let pdu = match OamPdu::parse(received.bytes) {
            Ok(pdu) => pdu,
            Err(error) => {
                status.record_parse_error(error);
                continue;
            }
        };
        status.record_rx(pdu.code);

        let response = match pdu.code {
            CODE_INFORMATION => {
                match ieee.handle_information(pdu.payload, source_mac, &config, &mut ctc) {
                    Ok(payload) => {
                        status.record_ieee_operational();
                        Some(build(source_mac, FLAGS_STABLE, CODE_INFORMATION, &payload))
                    }
                    Err(error) => {
                        status.record_parse_error(error);
                        None
                    }
                }
            }
            CODE_EVENT_NOTIFICATION => {
                ieee.event_rx += 1;
                status.record_event("link-event", "OAM event notification received".to_owned());
                None
            }
            CODE_ORGANIZATION_SPECIFIC if config.ctc_enabled() => {
                match ctc.handle_organization_pdu(pdu.payload, &config, source_mac) {
                    Ok(outcome) => {
                        for event in outcome.events {
                            status.record_event("ctc", event);
                        }
                        outcome.response.map(|payload| {
                            build(
                                source_mac,
                                FLAGS_STABLE,
                                CODE_ORGANIZATION_SPECIFIC,
                                &payload,
                            )
                        })
                    }
                    Err(error) => {
                        status.record_parse_error(error);
                        None
                    }
                }
            }
            CODE_VARIABLE_REQUEST => {
                status.record_event(
                    "unsupported",
                    "IEEE Variable Request received while capability is disabled".to_owned(),
                );
                None
            }
            CODE_LOOPBACK_CONTROL => {
                status.record_event(
                    "unsupported",
                    "IEEE remote loopback request received while capability is disabled".to_owned(),
                );
                None
            }
            code => {
                status.record_event("unsupported", format!("OAM code 0x{code:02x} ignored"));
                None
            }
        };
        let ctc_snapshot = ctc.snapshot();
        let current_service_ready = link.is_up() && ctc_snapshot.authentication == "accepted";
        publish_service_ready(service_ready.as_deref(), current_service_ready);
        status.update_ctc(ctc_snapshot);

        if let Some(response) = response {
            if let Err(error) = socket.send(&response) {
                if line_is_down(&error) {
                    reset_sessions(&mut ieee, &mut ctc, &status);
                    publish_service_ready(service_ready.as_deref(), false);
                    status.record_event("line", "PON control netdev is down".to_owned());
                    continue;
                }
                return Err(error);
            }
            status.record_tx();
        }
    }
}

fn publish_service_ready(path: Option<&Path>, ready: bool) {
    if let Err(error) = sync_service_ready(path, ready) {
        println!("PON service LED state update failed: {error}");
    }
}

fn reset_sessions(ieee: &mut IeeeSession, ctc: &mut CtcSession, status: &StatusHub) {
    *ieee = IeeeSession::new();
    *ctc = CtcSession::new();
    status.reset_sessions(ctc.snapshot());
}
