//! Strict interchange format for a moderator-reviewed full week.
//! This is not a selector for the currently inaccessible university HTML.
use serde_json::{Value, json};
use std::collections::HashSet;

fn time(s: &str) -> bool {
    let b = s.as_bytes();
    b.len() == 5
        && b[2] == b':'
        && [b[0], b[1], b[3], b[4]]
            .into_iter()
            .all(|c| c.is_ascii_digit())
        && (b[0] - b'0') * 10 + (b[1] - b'0') < 24
        && (b[3] - b'0') * 10 + (b[4] - b'0') < 60
}

fn day(s: &str) -> Option<u64> {
    match s.to_lowercase().as_str() {
        "1" | "понедельник" => Some(1),
        "2" | "вторник" => Some(2),
        "3" | "среда" => Some(3),
        "4" | "четверг" => Some(4),
        "5" | "пятница" => Some(5),
        "6" | "суббота" => Some(6),
        "7" | "воскресенье" => Some(7),
        _ => None,
    }
}

fn cells(line: &str) -> Option<Vec<&str>> {
    Some(
        line.strip_prefix('|')?
            .strip_suffix('|')?
            .split('|')
            .map(str::trim)
            .collect(),
    )
}

fn separator(s: &str) -> bool {
    let s = s.trim_matches(':');
    s.len() >= 3 && s.bytes().all(|b| b == b'-')
}

pub(super) fn parse(raw: &str) -> Option<Vec<Value>> {
    if raw.len() > 48 * 1024
        || raw
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
    {
        return None;
    }
    let mut lines = raw.lines().filter(|l| !l.trim().is_empty());
    let first = lines.next()?;
    let markdown = first.trim().starts_with('|');
    let mut output = Vec::new();
    let mut seen = HashSet::new();
    if markdown {
        let header: Vec<_> = cells(first.trim())?
            .into_iter()
            .map(str::to_lowercase)
            .collect();
        if header != ["день", "начало", "конец", "название", "аудитория"]
            && header != ["day", "start", "end", "title", "location"]
        {
            return None;
        }
        let separators = cells(lines.next()?.trim())?;
        if separators.len() != 5 || !separators.into_iter().all(separator) {
            return None;
        }
    }
    for line in (!markdown).then_some(first).into_iter().chain(lines) {
        let mut row: Vec<_> = if markdown {
            cells(line.trim())?
        } else {
            line.split('\t').map(str::trim).collect()
        };
        if !markdown && row.len() == 4 {
            row.push("");
        }
        if row.len() != 5 || output.len() >= 40 {
            return None;
        }
        let d = day(row[0])?;
        let [start, end, title, location] = [row[1], row[2], row[3], row[4]];
        if !time(start)
            || !time(end)
            || start >= end
            || !(2..=150).contains(&title.chars().count())
            || location.chars().count() > 150
            || [title, location].into_iter().any(|s| {
                s.chars().any(|c| {
                    c.is_control()
                        || (markdown
                            && matches!(c, '\\' | '<' | '>' | '[' | ']' | '\u{0060}' | '*'))
                })
            })
            || !seen.insert((d, start, end, title, location))
        {
            return None;
        }
        output.push(json!({"day":d,"start":start,"end":end,"title":title,"location":location}));
    }
    (!output.is_empty()).then_some(output)
}

// Convert dates to an ordinal relative to 2000-01-01. The SQL import uses
// Asia/Barnaul; the observed AltSU feed labels the same UTC+07 campus time
// Asia/Krasnoyarsk. Dates, not the feed's event order, select the requested week.
fn ordinal(s: &str) -> Option<u32> {
    if s.len() != 8 || !s.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let y: u32 = s[..4].parse().ok()?;
    let m: usize = s[4..6].parse().ok()?;
    let d: u32 = s[6..].parse().ok()?;
    if !(2000..=2100).contains(&y) || !(1..=12).contains(&m) {
        return None;
    }
    let leap = |year: u32| year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
    let months = [
        31,
        28 + u32::from(leap(y)),
        31,
        30,
        31,
        30,
        31,
        31,
        30,
        31,
        30,
        31,
    ];
    if !(1..=months[m - 1]).contains(&d) {
        return None;
    }
    let years: u32 = (2000..y).map(|year| 365 + u32::from(leap(year))).sum();
    Some(years + months[..m - 1].iter().sum::<u32>() + d - 1)
}

pub(super) fn week_ordinal(week: &str) -> Option<u32> {
    if week.len() != 10 || !week.is_ascii() || &week[4..5] != "-" || &week[7..8] != "-" {
        return None;
    }
    let monday = ordinal(&week.replace('-', ""))?;
    ((monday + 5) % 7 == 0).then_some(monday)
}

// Current campus week from UTC seconds, using the official current UTC+07 zone.
pub(super) fn campus_weeks(seconds: u64) -> Option<[String; 2]> {
    let day = seconds.checked_add(7 * 3600)? / 86400;
    let day = u32::try_from(day.checked_sub(10957)?).ok()?;
    let monday = day.checked_sub((day + 5) % 7)?;
    Some([ordinal_date(monday)?, ordinal_date(monday.checked_add(7)?)?])
}

fn ordinal_date(mut day: u32) -> Option<String> {
    for year in 2000..=2100 {
        let leap = year % 4 == 0 && (year % 100 != 0 || year % 400 == 0);
        let months = [
            31,
            28 + u32::from(leap),
            31,
            30,
            31,
            30,
            31,
            31,
            30,
            31,
            30,
            31,
        ];
        for (month, days) in months.into_iter().enumerate() {
            if day < days {
                return Some(format!("{year:04}-{:02}-{:02}", month + 1, day + 1));
            }
            day -= days;
        }
    }
    None
}

fn campus_stamp(s: &str) -> Option<(u32, String)> {
    if s.len() != 15
        || !s.is_ascii()
        || s.as_bytes()[8] != b'T'
        || &s[13..] != "00"
        || !s[9..13].bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let clock = format!("{}:{}", &s[9..11], &s[11..13]);
    time(&clock).then_some((ordinal(&s[..8])?, clock))
}

fn ics_text(s: &str) -> Option<String> {
    let mut out = String::new();
    let mut chars = s.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            match chars.next()? {
                '\\' => out.push('\\'),
                ',' => out.push(','),
                ';' => out.push(';'),
                _ => return None,
            }
        } else if c.is_control() {
            return None;
        } else {
            out.push(c);
        }
    }
    Some(out.trim().to_owned())
}

// Strict subset of the official public AltSU export, not a generic RFC5545 parser.
// All events are checked before the selected week's nonempty snapshot is returned.
pub(super) fn parse_asu_ics(raw: &str, group: &str, week: &str) -> Option<Vec<Value>> {
    use std::collections::HashMap;
    if raw.len() > 48 * 1024
        || raw
            .chars()
            .any(|c| c.is_control() && !matches!(c, '\r' | '\n' | '\t'))
    {
        return None;
    }
    let monday = week_ordinal(week)?;
    let mut lines: Vec<String> = Vec::new();
    for line in raw.lines() {
        if let Some(rest) = line.strip_prefix(' ').or_else(|| line.strip_prefix('\t')) {
            lines.last_mut()?.push_str(rest);
        } else {
            lines.push(line.to_owned());
        }
    }
    if lines.first()?.as_str() != "BEGIN:VCALENDAR" || lines.last()?.as_str() != "END:VCALENDAR" {
        return None;
    }
    let expected_name = format!("Группа {group}, АлтГУ");
    let mut header = HashSet::new();
    let mut uids = HashSet::new();
    let mut rows = Vec::new();
    let mut seen = HashSet::new();
    let mut event: Option<HashMap<&str, &str>> = None;
    let mut zone = false;
    let mut zone_seen = false;
    let mut standard = false;
    for line in &lines[1..lines.len() - 1] {
        match line.as_str() {
            "BEGIN:VTIMEZONE" if event.is_none() && !zone && !zone_seen => {
                zone = true;
                zone_seen = true;
            }
            "END:VTIMEZONE" if zone && !standard => zone = false,
            "BEGIN:STANDARD" if zone && !standard => standard = true,
            "END:STANDARD" if zone && standard => standard = false,
            "BEGIN:VEVENT" if !zone && event.is_none() => event = Some(HashMap::new()),
            "END:VEVENT" if !zone => {
                let fields = event.take()?;
                if fields.get("STATUS") != Some(&"CONFIRMED") {
                    return None;
                }
                let uid = *fields.get("UID")?;
                if uid.is_empty() || !uids.insert(uid) || uids.len() > 200 {
                    return None;
                }
                let (date, start) = campus_stamp(fields.get("DTSTART;TZID=Asia/Krasnoyarsk")?)?;
                let (end_date, end) = campus_stamp(fields.get("DTEND;TZID=Asia/Krasnoyarsk")?)?;
                if date != end_date || start >= end {
                    return None;
                }
                let mut title = ics_text(fields.get("SUMMARY")?)?;
                let location = ics_text(fields.get("LOCATION")?)?;
                if let Some(rest) = title.strip_prefix(&format!("{start} ")) {
                    title = rest.to_owned();
                }
                if !location.is_empty() {
                    if let Some(rest) = title.strip_suffix(&format!(" ({location})")) {
                        title = rest.to_owned();
                    }
                }
                if !(2..=150).contains(&title.chars().count()) || location.chars().count() > 150 {
                    return None;
                }
                if (monday..monday + 7).contains(&date) {
                    let day = date - monday + 1;
                    if rows.len() >= 40
                        || !seen.insert((
                            day,
                            start.clone(),
                            end.clone(),
                            title.clone(),
                            location.clone(),
                        ))
                    {
                        return None;
                    }
                    rows.push(json!({"day":day,"start":start,"end":end,"title":title,"location":location}));
                }
            }
            _ => {
                let (key, val) = line.split_once(':')?;
                if zone {
                    if !matches!(
                        key,
                        "TZID"
                            | "X-LIC-LOCATION"
                            | "TZOFFSETFROM"
                            | "TZOFFSETTO"
                            | "TZNAME"
                            | "DTSTART"
                    ) {
                        return None;
                    }
                    if matches!(key, "TZID" | "X-LIC-LOCATION") && val != "Asia/Krasnoyarsk" {
                        return None;
                    }
                    if matches!(key, "TZOFFSETFROM" | "TZOFFSETTO") && val != "+0700" {
                        return None;
                    }
                } else if let Some(fields) = event.as_mut() {
                    if !matches!(
                        key,
                        "DTSTART;TZID=Asia/Krasnoyarsk"
                            | "DTEND;TZID=Asia/Krasnoyarsk"
                            | "DTSTAMP"
                            | "UID"
                            | "CLASS"
                            | "DESCRIPTION"
                            | "LOCATION"
                            | "SEQUENCE"
                            | "STATUS"
                            | "SUMMARY"
                            | "TRANSP"
                    ) || fields.insert(key, val).is_some()
                    {
                        return None;
                    }
                } else {
                    let valid = match key {
                        "PRODID" => val == "-//Altai State University//Timetable Calendar//RU",
                        "VERSION" => val == "2.0",
                        "CALSCALE" => val == "GREGORIAN",
                        "METHOD" => val == "PUBLISH",
                        "X-WR-CALNAME" => val == expected_name,
                        "X-WR-TIMEZONE" => val == "Asia/Krasnoyarsk",
                        _ => false,
                    };
                    if !valid || !header.insert(key) {
                        return None;
                    }
                }
            }
        }
    }
    if event.is_some() || zone || !zone_seen || header.len() != 6 || rows.is_empty() {
        return None;
    }
    Some(rows)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn asu_ics_selects_one_week_and_checks_group() {
        let head = "BEGIN:VCALENDAR\nPRODID:-//Altai State University//Timetable Calendar//RU\nVERSION:2.0\nCALSCALE:GREGORIAN\nMETHOD:PUBLISH\nX-WR-CALNAME:Группа QA, АлтГУ\nX-WR-TIMEZONE:Asia/Krasnoyarsk\nBEGIN:VTIMEZONE\nTZID:Asia/Krasnoyarsk\nX-LIC-LOCATION:Asia/Krasnoyarsk\nBEGIN:STANDARD\nTZOFFSETFROM:+0700\nTZOFFSETTO:+0700\nTZNAME:KRAST\nDTSTART:19700101T000000\nEND:STANDARD\nEND:VTIMEZONE\n";
        let event = "BEGIN:VEVENT\nDTSTART;TZID=Asia/Krasnoyarsk:20261216T112000\nDTEND;TZID=Asia/Krasnoyarsk:20261216T125000\nUID:1\nDESCRIPTION:Ignored name\nLOCATION:04Д\nSTATUS:CONFIRMED\nSUMMARY:11:20 QA lesson (04Д)\nEND:VEVENT\n";
        let next = event
            .replace("20261216", "20261221")
            .replace("UID:1", "UID:2");
        let raw = format!("{head}{event}{next}END:VCALENDAR");
        let rows = parse_asu_ics(&raw, "QA", "2026-12-14").unwrap();
        assert_eq!(
            rows,
            vec![
                json!({"day":3,"start":"11:20","end":"12:50","title":"QA lesson","location":"04Д"})
            ]
        );
        assert!(parse_asu_ics(&raw, "Other", "2026-12-14").is_none());
        assert!(parse_asu_ics(&raw, "QA", "2026-12-15").is_none());
        assert!(parse_asu_ics(&raw, "QA", "2026-12-28").is_none());
        assert!(
            parse_asu_ics(&raw.replace("CONFIRMED", "CANCELLED"), "QA", "2026-12-14").is_none()
        );
        assert!(parse_asu_ics(&raw.replace("END:VCALENDAR", ""), "QA", "2026-12-14").is_none());
    }

    #[test]
    fn campus_week_rollover() {
        // 2026-12-20 17:00 UTC is Monday at the campus.
        assert_eq!(
            campus_weeks(1_797_786_000).unwrap(),
            ["2026-12-21", "2026-12-28"]
        );
        assert_eq!(
            campus_weeks(1_797_785_999).unwrap(),
            ["2026-12-14", "2026-12-21"]
        );
        assert!(campus_weeks(0).is_none());
        assert!(campus_weeks(u64::MAX).is_none());
    }

    #[test]
    fn strict_table_and_tsv() {
        let header =
            "| День | Начало | Конец | Название | Аудитория |\n| --- | --- | --- | --- | --- |\n";
        let row = "| Понедельник | 09:00 | 10:30 | QA lesson | QA room |";
        let table = format!("{header}{row}");
        assert_eq!(
            parse(&table).unwrap(),
            parse("1\t09:00\t10:30\tQA lesson\tQA room").unwrap()
        );
        assert!(parse("1\t09:00\t10:30\tQA lesson").is_some());
        for invalid in [
            "404 Not Found".to_owned(),
            header.to_owned(),
            format!("{table}\n{row}"),
            format!("{table}\nIncomplete page"),
            table.replace("09:00", "29:00"),
            table.replace("10:30", "08:30"),
            table.replace("QA lesson", "[link](https://example.invalid)"),
            table.replace("Название", "Unknown column"),
            "1\t09:00\t10:30\tQA lesson\troom\textra".to_owned(),
        ] {
            assert!(parse(&invalid).is_none());
        }
    }
}
