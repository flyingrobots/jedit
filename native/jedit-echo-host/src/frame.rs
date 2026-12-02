//! Reads one request line without ever holding more than a stated limit.

use std::io::{self, BufRead};

/// How much of an oversized line is kept to find its request id.
const SNIFF_BYTES: usize = 512;
const REQUEST_ID_PREFIX: &[u8] = b"{\"requestId\":";

#[derive(Debug, Eq, PartialEq)]
pub enum Frame {
    /// One complete line, without its newline.
    Line(Vec<u8>),
    /// A line longer than the limit, discarded as it was read. The request id
    /// is 0 when the line does not begin as the wire contract requires.
    TooLarge { request_id: u64 },
    /// The end of the input.
    End,
}

pub fn read_frame(reader: &mut impl BufRead, limit: usize) -> io::Result<Frame> {
    let mut line = Vec::new();
    let mut overflow = false;
    let mut seen = false;
    loop {
        let (consumed, done) = {
            let buffer = reader.fill_buf()?;
            if buffer.is_empty() {
                break;
            }
            seen = true;
            let newline = buffer.iter().position(|byte| *byte == b'\n');
            let chunk = &buffer[..newline.unwrap_or(buffer.len())];
            if overflow {
                // Discard.
            } else if line.len() + chunk.len() > limit {
                overflow = true;
                let room = SNIFF_BYTES.saturating_sub(line.len());
                line.extend_from_slice(&chunk[..chunk.len().min(room)]);
                line.truncate(SNIFF_BYTES);
            } else {
                line.extend_from_slice(chunk);
            }
            (newline.map_or(buffer.len(), |at| at + 1), newline.is_some())
        };
        reader.consume(consumed);
        if done {
            break;
        }
    }
    Ok(match (seen, overflow) {
        (false, _) => Frame::End,
        (true, true) => Frame::TooLarge {
            request_id: request_id_prefix(&line).unwrap_or(0),
        },
        (true, false) => Frame::Line(line),
    })
}

/// The request id of a line written as the wire contract requires: the line
/// begins `{"requestId":`, then decimal digits, then `,` or `}`. Anything else
/// (the field later in the line, whitespace around the colon, a sign) is not
/// the contract and has no id.
pub fn request_id_prefix(line: &[u8]) -> Option<u64> {
    let rest = line.strip_prefix(REQUEST_ID_PREFIX)?;
    let digits = rest.iter().take_while(|byte| byte.is_ascii_digit()).count();
    if digits == 0 || !matches!(rest.get(digits), Some(b',' | b'}')) {
        return None;
    }
    rest[..digits].iter().try_fold(0_u64, |id, digit| {
        id.checked_mul(10)?.checked_add(u64::from(digit - b'0'))
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;

    fn frames(input: &[u8], limit: usize) -> Vec<Frame> {
        let mut reader = Cursor::new(input.to_vec());
        let mut out = Vec::new();
        loop {
            match read_frame(&mut reader, limit).expect("read") {
                Frame::End => return out,
                frame => out.push(frame),
            }
        }
    }

    #[test]
    fn lines_within_the_limit_are_returned_whole() {
        assert_eq!(
            frames(b"ab\ncd", 8),
            vec![Frame::Line(b"ab".to_vec()), Frame::Line(b"cd".to_vec())]
        );
    }

    #[test]
    fn a_line_over_the_limit_is_discarded_and_names_its_request() {
        let mut input = b"{\"requestId\":42,\"pad\":\"".to_vec();
        input.extend(std::iter::repeat(b'x').take(100_000));
        input.extend_from_slice(b"\"}\nok\n");
        assert_eq!(
            frames(&input, 1024),
            vec![
                Frame::TooLarge { request_id: 42 },
                Frame::Line(b"ok".to_vec())
            ]
        );
    }

    #[test]
    fn the_id_must_be_the_first_field_written_without_spaces() {
        assert_eq!(
            request_id_prefix(b"{\"requestId\":42,\"kind\":1}"),
            Some(42)
        );
        assert_eq!(request_id_prefix(b"{\"requestId\":7}"), Some(7));
        for bad in [
            &b"{\"requestId\" : 42,"[..],
            b"{\"kind\":1,\"requestId\":42}",
            b"{ \"requestId\":42,",
            b"{\"requestId\":-1,",
            b"{\"requestId\":,",
            b"{\"requestId\":99999999999999999999,",
        ] {
            assert_eq!(
                request_id_prefix(bad),
                None,
                "{}",
                String::from_utf8_lossy(bad)
            );
        }
    }

    #[test]
    fn an_oversized_line_without_a_request_id_is_request_zero() {
        let mut input = vec![b'x'; 5000];
        input.push(b'\n');
        assert_eq!(frames(&input, 16), vec![Frame::TooLarge { request_id: 0 }]);
    }

    #[test]
    fn a_line_of_exactly_the_limit_is_accepted() {
        assert_eq!(frames(b"abcd\n", 4), vec![Frame::Line(b"abcd".to_vec())]);
    }
}
