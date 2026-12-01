//! SQL 脚本切分器。
//!
//! 不能用正则切分：必须正确处理字符串字面量、反引号标识符、行注释、块注释，
//! 以及 MySQL 的 `DELIMITER` 指令（存储过程体内部含分号）。

/// 去掉语句开头的空白和注释，返回真正要执行的 SQL。
///
/// 切分器**保留**注释（注释可能出现在语句中间，比如 `SELECT /*+ hint */ 1`），
/// 但判断「这条语句是不是只有注释」时必须先剥掉开头的注释 ——
/// 否则 `-- 建表` 后面跟 `CREATE TABLE ...` 会被当成「以 -- 开头」整块跳过，
/// 建表语句就静默不执行了。
pub fn strip_leading_comments(s: &str) -> &str {
    let b: Vec<char> = s.chars().collect();
    let n = b.len();
    let mut i = 0usize;
    loop {
        while i < n && b[i].is_whitespace() {
            i += 1;
        }
        if i >= n {
            break;
        }
        // 行注释 -- （后必须跟空白）
        if b[i] == '-' && i + 1 < n && b[i + 1] == '-' && (i + 2 >= n || b[i + 2].is_whitespace()) {
            while i < n && b[i] != '\n' {
                i += 1;
            }
            continue;
        }
        // 行注释 #
        if b[i] == '#' {
            while i < n && b[i] != '\n' {
                i += 1;
            }
            continue;
        }
        // 块注释 /* ... */
        if b[i] == '/' && i + 1 < n && b[i + 1] == '*' {
            i += 2;
            while i + 1 < n && !(b[i] == '*' && b[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(n);
            continue;
        }
        break;
    }
    let byte_off: usize = b[..i].iter().map(|c| c.len_utf8()).sum();
    &s[byte_off..]
}

/// 这条语句去掉开头注释后是否还有实际内容
pub fn has_sql(s: &str) -> bool {
    !strip_leading_comments(s).trim().is_empty()
}

/// 把脚本切成语句列表，同时处理 `DELIMITER xx` 指令。
pub fn split(script: &str) -> Vec<String> {
    let mut out = Vec::new();
    let mut cur = String::new();
    let mut delimiter = String::from(";");

    let bytes: Vec<char> = script.chars().collect();
    let n = bytes.len();
    let mut i = 0usize;

    // 当前是否处于语句起始（用于识别 DELIMITER 指令，它只在语句开头有效）
    let mut at_stmt_start = true;

    while i < n {
        let c = bytes[i];

        // 行注释 -- 或 #（-- 后必须跟空白）
        if c == '-'
            && i + 1 < n
            && bytes[i + 1] == '-'
            && (i + 2 >= n || bytes[i + 2].is_whitespace())
        {
            while i < n && bytes[i] != '\n' {
                cur.push(bytes[i]);
                i += 1;
            }
            continue;
        }
        if c == '#' {
            while i < n && bytes[i] != '\n' {
                cur.push(bytes[i]);
                i += 1;
            }
            continue;
        }
        // 块注释
        if c == '/' && i + 1 < n && bytes[i + 1] == '*' {
            cur.push_str("/*");
            i += 2;
            while i < n {
                if bytes[i] == '*' && i + 1 < n && bytes[i + 1] == '/' {
                    cur.push_str("*/");
                    i += 2;
                    break;
                }
                cur.push(bytes[i]);
                i += 1;
            }
            continue;
        }
        // 字符串 / 标识符字面量
        if c == '\'' || c == '"' || c == '`' {
            let quote = c;
            cur.push(c);
            i += 1;
            while i < n {
                let ch = bytes[i];
                cur.push(ch);
                i += 1;
                if ch == '\\' && quote != '`' && i < n {
                    // 转义字符
                    cur.push(bytes[i]);
                    i += 1;
                    continue;
                }
                if ch == quote {
                    // 连续两个引号表示转义
                    if i < n && bytes[i] == quote {
                        cur.push(bytes[i]);
                        i += 1;
                        continue;
                    }
                    break;
                }
            }
            at_stmt_start = false;
            continue;
        }

        // DELIMITER 指令（仅语句开头）
        if at_stmt_start && (c == 'd' || c == 'D') {
            let rest: String = bytes[i..n].iter().take(10).collect();
            if rest.to_ascii_uppercase().starts_with("DELIMITER") {
                // 吃掉整行
                let mut line = String::new();
                while i < n && bytes[i] != '\n' {
                    line.push(bytes[i]);
                    i += 1;
                }
                let new_delim = line["DELIMITER".len()..].trim().to_string();
                if !new_delim.is_empty() {
                    delimiter = new_delim;
                }
                cur.clear();
                continue;
            }
        }

        // 分隔符匹配
        if c == delimiter.chars().next().unwrap_or(';') {
            let delim_chars: Vec<char> = delimiter.chars().collect();
            if i + delim_chars.len() <= n && bytes[i..i + delim_chars.len()] == delim_chars[..] {
                let stmt = cur.trim().to_string();
                if !stmt.is_empty() {
                    out.push(stmt);
                }
                cur.clear();
                i += delim_chars.len();
                at_stmt_start = true;
                continue;
            }
        }

        if !c.is_whitespace() {
            at_stmt_start = false;
        }
        cur.push(c);
        i += 1;
    }

    let tail = cur.trim().to_string();
    if !tail.is_empty() {
        out.push(tail);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::{has_sql, split, strip_leading_comments};
    use proptest::prelude::*;

    #[test]
    fn splits_simple() {
        assert_eq!(split("SELECT 1; SELECT 2"), vec!["SELECT 1", "SELECT 2"]);
    }

    #[test]
    fn keeps_semicolon_in_string() {
        assert_eq!(split("SELECT 'a;b'"), vec!["SELECT 'a;b'"]);
    }

    #[test]
    fn handles_comments() {
        assert_eq!(
            split("-- hi; there\nSELECT 1; /* x;y */ SELECT 2"),
            vec!["-- hi; there\nSELECT 1", "/* x;y */ SELECT 2"]
        );
    }

    #[test]
    fn strip_leading_line_comment() {
        assert_eq!(strip_leading_comments("-- hi\nSELECT 1"), "SELECT 1");
    }

    #[test]
    fn strip_leading_hash_comment() {
        assert_eq!(strip_leading_comments("# hi\nSELECT 1"), "SELECT 1");
    }

    #[test]
    fn strip_leading_block_comment() {
        assert_eq!(strip_leading_comments("/* hi */ SELECT 1"), "SELECT 1");
    }

    #[test]
    fn strip_multiple_leading_comments() {
        assert_eq!(
            strip_leading_comments("-- a\n/* b */\n# c\nSELECT 1"),
            "SELECT 1"
        );
    }

    #[test]
    fn strip_keeps_inline_comment() {
        // 语句中间的注释不能动
        assert_eq!(
            strip_leading_comments("SELECT /*+ hint */ 1"),
            "SELECT /*+ hint */ 1"
        );
    }

    #[test]
    fn strip_only_comments_gives_empty() {
        assert_eq!(strip_leading_comments("-- only comment\n"), "");
        assert_eq!(strip_leading_comments("/* only */"), "");
        assert_eq!(
            strip_leading_comments(
                "   
	 "
            ),
            ""
        );
    }

    #[test]
    fn has_sql_detects_comment_only() {
        assert!(!has_sql("-- just a comment"));
        assert!(!has_sql("/* x */"));
        assert!(!has_sql("   "));
        assert!(has_sql("-- c\nSELECT 1"));
        assert!(has_sql("SELECT 1"));
    }

    #[test]
    fn strip_handles_unicode() {
        assert_eq!(strip_leading_comments("-- 中文注释\nSELECT 1"), "SELECT 1");
    }

    #[test]
    fn comment_plus_statement_is_not_dropped() {
        // 回归：切分后第一段是「注释 + 建表」，不能被当成纯注释跳过
        let got = split("-- 建表\nCREATE TABLE t (id INT);");
        assert_eq!(got.len(), 1);
        assert!(has_sql(&got[0]), "注释+语句必须被识别为有内容");
    }

    #[test]
    fn handles_delimiter() {
        let sql = "DELIMITER $$\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END$$\nDELIMITER ;\nSELECT 3;";
        let got = split(sql);
        assert_eq!(got.len(), 2, "got: {got:?}");
        assert!(got[0].contains("SELECT 2"));
        assert_eq!(got[1], "SELECT 3");
    }

    proptest! {
        #[test]
        fn split_never_panics(s in ".*") {
            let parts = split(&s);
            let _ = has_sql(&s);
            for p in parts {
                let _ = has_sql(&p);
            }
        }
    }
}
