use std::env;
use std::io::{self, BufReader, Write};
use std::path::PathBuf;

use jedit_echo_host::bounded_read::limits::MAX_FRAME_BYTES;
use jedit_echo_host::frame::{read_frame, Frame};
use jedit_echo_host::host::JeditEchoHost;
use jedit_echo_host::protocol::{HostRequest, HostResponse};

const WAL_DIR_ENV: &str = "JEDIT_ECHO_WAL_DIR";
const DEFAULT_WAL_DIR: &str = ".jedit/echo-wal";

fn main() -> anyhow::Result<()> {
    let wal_root = env::var_os(WAL_DIR_ENV)
        .map(PathBuf::from)
        .unwrap_or_else(|| PathBuf::from(DEFAULT_WAL_DIR));
    let mut host = JeditEchoHost::open(&wal_root)?;
    let mut stdin = BufReader::new(io::stdin().lock());
    let mut stdout = io::BufWriter::new(io::stdout().lock());
    loop {
        let response = match read_frame(&mut stdin, MAX_FRAME_BYTES)? {
            Frame::End => return Ok(()),
            Frame::TooLarge { request_id } => HostResponse::Obstructed {
                request_id,
                code: "frame-too-large".to_owned(),
                message: format!("a request line may not exceed {MAX_FRAME_BYTES} bytes"),
            },
            Frame::Line(line) if line.iter().all(u8::is_ascii_whitespace) => continue,
            Frame::Line(line) => match serde_json::from_slice::<HostRequest>(&line) {
                Ok(request) => host.handle(request),
                Err(error) => HostResponse::Obstructed {
                    request_id: 0,
                    code: "invalid-protocol-request".to_owned(),
                    message: error.to_string(),
                },
            },
        };
        serde_json::to_writer(&mut stdout, &response)?;
        stdout.write_all(b"\n")?;
        stdout.flush()?;
    }
}
