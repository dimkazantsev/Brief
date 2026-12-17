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

#[cfg(test)]
mod tests {
    use super::*;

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
