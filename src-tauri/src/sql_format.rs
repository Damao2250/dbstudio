//! SQL 格式化（美化）。
//!
//! 目标不是做完整的 SQL 解析器，而是把「一行到底」的 SQL 排成可读的多行结构：
//! - 关键字大写
//! - 主句（SELECT / FROM / WHERE / GROUP BY / …）各占一行
//! - 列表项（SELECT 的列、GROUP BY 的列、SET 的赋值）每项一行并缩进
//! - `AND` / `OR` 在 WHERE / ON 里换行缩进
//! - 字符串、注释、括号内的子查询原样保留语义
//!
//! 对无法识别的输入保持原样，绝不吞字符。

#[derive(Debug, Clone, PartialEq, Eq)]
enum Tok {
    /// 关键字（已大写）或标识符
    Word(String),
    /// 字符串 / 引号标识符，原样保留
    Quoted(String),
    Number(String),
    Comment(String),
    Punct(char),
    /// 多字符运算符
    Op(String),
}

fn tokenize(sql: &str) -> Vec<Tok> {
    let b: Vec<char> = sql.chars().collect();
    let mut out = Vec::new();
    let mut i = 0usize;

    while i < b.len() {
        let c = b[i];

        // 空白
        if c.is_whitespace() {
            i += 1;
            continue;
        }

        // 行注释
        if c == '-' && i + 1 < b.len() && b[i + 1] == '-' {
            let start = i;
            while i < b.len() && b[i] != '\n' {
                i += 1;
            }
            out.push(Tok::Comment(b[start..i].iter().collect()));
            continue;
        }

        // 块注释
        if c == '/' && i + 1 < b.len() && b[i + 1] == '*' {
            let start = i;
            i += 2;
            while i + 1 < b.len() && !(b[i] == '*' && b[i + 1] == '/') {
                i += 1;
            }
            i = (i + 2).min(b.len());
            out.push(Tok::Comment(b[start..i].iter().collect()));
            continue;
        }

        // 字符串 / 引号标识符
        if c == '\'' || c == '"' || c == '`' {
            let quote = c;
            let start = i;
            i += 1;
            while i < b.len() {
                if b[i] == '\\' && quote == '\'' {
                    i += 2;
                    continue;
                }
                if b[i] == quote {
                    // 双写转义 ''
                    if i + 1 < b.len() && b[i + 1] == quote {
                        i += 2;
                        continue;
                    }
                    i += 1;
                    break;
                }
                i += 1;
            }
            out.push(Tok::Quoted(b[start..i.min(b.len())].iter().collect()));
            continue;
        }

        // 数字
        if c.is_ascii_digit() {
            let start = i;
            while i < b.len() && (b[i].is_ascii_digit() || b[i] == '.') {
                i += 1;
            }
            out.push(Tok::Number(b[start..i].iter().collect()));
            continue;
        }

        // 标识符 / 关键字
        if c.is_alphanumeric() || c == '_' || c == '@' || c == '$' {
            let start = i;
            while i < b.len()
                && (b[i].is_alphanumeric() || b[i] == '_' || b[i] == '@' || b[i] == '$')
            {
                i += 1;
            }
            let w: String = b[start..i].iter().collect();
            out.push(Tok::Word(w));
            continue;
        }

        // 多字符运算符
        let two: String = b[i..(i + 2).min(b.len())].iter().collect();
        if matches!(
            two.as_str(),
            "<>" | "!=" | "<=" | ">=" | "||" | "::" | "->" | "=>" | ":="
        ) {
            out.push(Tok::Op(two));
            i += 2;
            continue;
        }

        out.push(Tok::Punct(c));
        i += 1;
    }
    out
}

/// 主句关键字：前面换行，且不缩进
const CLAUSES: &[&str] = &[
    "SELECT",
    "FROM",
    "WHERE",
    "GROUP BY",
    "HAVING",
    "ORDER BY",
    "LIMIT",
    "OFFSET",
    "UNION",
    "UNION ALL",
    "INSERT INTO",
    "UPDATE",
    "DELETE FROM",
    "VALUES",
    "SET",
    "RETURNING",
    "WITH",
    "CREATE TABLE",
    "ALTER TABLE",
    "DROP TABLE",
];

/// 这些主句后面跟列表，需要每项一行
const LIST_CLAUSES: &[&str] = &[
    "SELECT",
    "GROUP BY",
    "ORDER BY",
    "SET",
    "VALUES",
    "RETURNING",
    "WITH",
];

/// 这些主句后面跟条件，AND/OR 换行
const COND_CLAUSES: &[&str] = &["WHERE", "HAVING", "ON"];

/// 这些关键字后面接 `(` 时要留空格；其余（COUNT/SUM/…）视为函数调用，紧贴括号
const SPACE_BEFORE_PAREN: &[&str] = &[
    "IN",
    "VALUES",
    "EXISTS",
    "ON",
    "USING",
    "AND",
    "OR",
    "NOT",
    "SELECT",
    "FROM",
    "WHERE",
    "HAVING",
    "BY",
    "SET",
    "RETURNING",
    "WITH",
    "UNION",
    "ALL",
    "DISTINCT",
    "JOIN",
    "AS",
    "THEN",
    "ELSE",
    "WHEN",
    "CASE",
    "CHECK",
    "DEFAULT",
    "REFERENCES",
    "TABLE",
    "INTO",
];

const JOIN_WORDS: &[&str] = &[
    "JOIN",
    "INNER JOIN",
    "LEFT JOIN",
    "RIGHT JOIN",
    "FULL JOIN",
    "CROSS JOIN",
    "LEFT OUTER JOIN",
    "RIGHT OUTER JOIN",
];

fn is_keyword(w: &str) -> bool {
    const KW: &[&str] = &[
        "SELECT",
        "FROM",
        "WHERE",
        "GROUP",
        "BY",
        "HAVING",
        "ORDER",
        "LIMIT",
        "OFFSET",
        "UNION",
        "ALL",
        "DISTINCT",
        "AS",
        "AND",
        "OR",
        "NOT",
        "NULL",
        "IS",
        "IN",
        "LIKE",
        "BETWEEN",
        "EXISTS",
        "CASE",
        "WHEN",
        "THEN",
        "ELSE",
        "END",
        "INSERT",
        "INTO",
        "VALUES",
        "UPDATE",
        "SET",
        "DELETE",
        "JOIN",
        "INNER",
        "LEFT",
        "RIGHT",
        "FULL",
        "OUTER",
        "CROSS",
        "ON",
        "USING",
        "ASC",
        "DESC",
        "CREATE",
        "TABLE",
        "ALTER",
        "DROP",
        "ADD",
        "COLUMN",
        "INDEX",
        "PRIMARY",
        "KEY",
        "FOREIGN",
        "REFERENCES",
        "UNIQUE",
        "DEFAULT",
        "CONSTRAINT",
        "CHECK",
        "VIEW",
        "RETURNING",
        "WITH",
        "RECURSIVE",
        "COUNT",
        "SUM",
        "AVG",
        "MIN",
        "MAX",
        "COALESCE",
        "CAST",
        "INTERVAL",
        "TRUE",
        "FALSE",
        "IF",
        "BEGIN",
        "COMMIT",
        "ROLLBACK",
        "TRUNCATE",
        "EXPLAIN",
        "ANALYZE",
        "PRAGMA",
        "AUTO_INCREMENT",
        "SERIAL",
        "INT",
        "INTEGER",
        "BIGINT",
        "SMALLINT",
        "VARCHAR",
        "CHAR",
        "TEXT",
        "BLOB",
        "BOOLEAN",
        "DATE",
        "TIME",
        "TIMESTAMP",
        "DATETIME",
        "DECIMAL",
        "NUMERIC",
        "FLOAT",
        "DOUBLE",
        "JSON",
        "UUID",
    ];
    KW.contains(&w.to_ascii_uppercase().as_str())
}

fn is_word(t: &Tok) -> Option<&str> {
    match t {
        Tok::Word(w) => Some(w.as_str()),
        _ => None,
    }
}

/// 把 `GROUP` + `BY` 这类相邻词合并成复合关键字
fn merge_phrases(toks: &[Tok]) -> Vec<Tok> {
    let mut out: Vec<Tok> = Vec::with_capacity(toks.len());
    let mut i = 0;
    while i < toks.len() {
        let mut merged = false;
        // 尝试 3 词、2 词组合
        for n in (2..=3).rev() {
            if i + n > toks.len() {
                continue;
            }
            let words: Option<Vec<&str>> = toks[i..i + n]
                .iter()
                .map(|t| is_word(t))
                .collect::<Option<Vec<_>>>();
            let Some(words) = words else { continue };
            let joined = words.join(" ").to_ascii_uppercase();
            if CLAUSES.contains(&joined.as_str()) || JOIN_WORDS.contains(&joined.as_str()) {
                out.push(Tok::Word(joined));
                i += n;
                merged = true;
                break;
            }
        }
        if !merged {
            out.push(toks[i].clone());
            i += 1;
        }
    }
    out
}

/// 从 `start` 往后看，当前主句的列表里是否有顶层逗号。
/// 有才需要每项一行；`SELECT 1` 这种单项保持单行。
fn list_has_comma(toks: &[Tok], start: usize) -> bool {
    let mut depth = 0i32;
    for t in &toks[start..] {
        match t {
            Tok::Punct('(') => depth += 1,
            Tok::Punct(')') => depth -= 1,
            Tok::Punct(',') if depth == 0 => return true,
            Tok::Punct(';') if depth == 0 => return false,
            Tok::Word(w) if depth == 0 => {
                let u = w.to_ascii_uppercase();
                if CLAUSES.contains(&u.as_str()) || JOIN_WORDS.contains(&u.as_str()) {
                    return false;
                }
            }
            _ => {}
        }
    }
    false
}

pub fn format(sql: &str) -> String {
    let toks = merge_phrases(&tokenize(sql));
    if toks.is_empty() {
        return sql.to_string();
    }

    let mut out = String::new();
    // 当前缩进层级
    let mut indent: usize = 0;
    // 括号深度：>0 时不做换行处理（保持子查询紧凑）
    let mut paren: usize = 0;
    // 当前处于哪种主句
    let mut clause: Option<String> = None;
    // 下一个 token 前是否要换行
    let mut newline = false;
    // 行首标记
    let mut at_line_start = true;
    // 上一个 token 如果是词，记下来判断 `(` 前要不要空格
    let mut prev_word: Option<String> = None;

    macro_rules! emit {
        ($s:expr) => {{
            let s: &str = $s;
            if newline && !at_line_start {
                out.push('\n');
                at_line_start = true;
            }
            newline = false;
            if at_line_start {
                for _ in 0..indent {
                    out.push_str("  ");
                }
                at_line_start = false;
            } else if !out.ends_with(' ')
                && !out.ends_with('(')
                && !out.ends_with('\n')
                && !matches!(s, "," | ")" | ";" | ".")
            {
                out.push(' ');
            }
            out.push_str(s);
        }};
    }

    let mut i = 0usize;
    while i < toks.len() {
        let t = &toks[i];

        match t {
            Tok::Comment(c) => {
                if !at_line_start {
                    out.push('\n');
                }
                for _ in 0..indent {
                    out.push_str("  ");
                }
                out.push_str(c.trim_end());
                out.push('\n');
                at_line_start = true;
                newline = false;
            }
            Tok::Punct('(') => {
                let need_space = match prev_word.as_deref() {
                    Some(w) => SPACE_BEFORE_PAREN.contains(&w.to_ascii_uppercase().as_str()),
                    None => false,
                };
                if need_space {
                    emit!("(");
                } else {
                    // 函数调用：紧贴前一个词
                    while out.ends_with(' ') {
                        out.pop();
                    }
                    if newline && !at_line_start {
                        out.push('\n');
                        at_line_start = true;
                    }
                    newline = false;
                    if at_line_start {
                        for _ in 0..indent {
                            out.push_str("  ");
                        }
                        at_line_start = false;
                    }
                    out.push('(');
                }
                prev_word = None;
                paren += 1;
                indent += 1;
            }
            Tok::Punct(')') => {
                paren = paren.saturating_sub(1);
                indent = indent.saturating_sub(1);
                // 去掉右括号前的换行
                while out.ends_with('\n') || out.ends_with(' ') {
                    out.pop();
                }
                at_line_start = false;
                out.push(')');
            }
            Tok::Punct(',') => {
                out.push(',');
                if paren == 0
                    && let Some(c) = &clause
                    && LIST_CLAUSES.contains(&c.as_str())
                {
                    newline = true;
                }
            }
            Tok::Punct(';') => {
                while out.ends_with('\n') || out.ends_with(' ') {
                    out.pop();
                }
                out.push(';');
                out.push('\n');
                at_line_start = true;
                indent = 0;
                clause = None;
                newline = false;
            }
            Tok::Punct('.') => {
                while out.ends_with(' ') {
                    out.pop();
                }
                at_line_start = false;
                out.push('.');
            }
            Tok::Punct(c) => {
                let mut buf = [0u8; 4];
                emit!(c.encode_utf8(&mut buf));
            }
            Tok::Word(w) => {
                let up = w.to_ascii_uppercase();
                let is_clause = CLAUSES.contains(&up.as_str());
                let is_join = JOIN_WORDS.contains(&up.as_str());

                if paren == 0 && (is_clause || is_join) {
                    // 主句另起一行
                    while out.ends_with('\n') || out.ends_with(' ') {
                        out.pop();
                    }
                    if !out.is_empty() {
                        out.push('\n');
                    }
                    at_line_start = true;
                    indent = 0;
                    newline = false;
                    clause = Some(up.clone());
                    emit!(&up);
                    prev_word = Some(up.clone());
                    if LIST_CLAUSES.contains(&up.as_str()) {
                        if list_has_comma(&toks, i + 1) {
                            indent = 1;
                            newline = true;
                        }
                    } else if COND_CLAUSES.contains(&up.as_str()) {
                        // WHERE / HAVING / ON：条件跟在同一行，AND/OR 才换行
                        indent = 1;
                    }
                    i += 1;
                    continue;
                }

                if paren == 0
                    && (up == "AND" || up == "OR")
                    && clause
                        .as_deref()
                        .map(|c| COND_CLAUSES.contains(&c))
                        .unwrap_or(false)
                {
                    indent = 1;
                    newline = true;
                    emit!(&up);
                    prev_word = Some(up.clone());
                    i += 1;
                    continue;
                }

                if is_keyword(w) {
                    emit!(&up);
                } else {
                    emit!(w);
                }
                prev_word = Some(up);
            }
            Tok::Quoted(s) | Tok::Number(s) | Tok::Op(s) => {
                emit!(s);
                prev_word = None;
            }
        }
        i += 1;
    }

    let mut s = out.trim_end().to_string();
    if !s.is_empty() && !s.ends_with(';') {
        s.push(';');
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn simple_select() {
        let out = format("select id, name from users where id > 10 and name like 'a%'");
        assert_eq!(
            out,
            "SELECT\n  id,\n  name\nFROM users\nWHERE id > 10\n  AND name LIKE 'a%';"
        );
    }

    #[test]
    fn uppercase_keywords() {
        let out = format("select 1");
        assert!(out.starts_with("SELECT"));
    }

    #[test]
    fn preserves_string_literals() {
        let out = format("select 'from where select' as x from t");
        assert!(
            out.contains("'from where select'"),
            "字符串内容不应被改动：{out}"
        );
    }

    #[test]
    fn preserves_backtick_identifiers() {
        let out = format("select `from`, `select` from `table`");
        assert!(out.contains("`from`"));
        assert!(out.contains("`select`"));
        assert!(out.contains("`table`"));
    }

    #[test]
    fn group_by_merges() {
        let out = format("select a, count(*) from t group by a order by a desc");
        assert!(out.contains("GROUP BY"), "{out}");
        assert!(out.contains("ORDER BY"), "{out}");
    }

    #[test]
    fn join_on_newline() {
        let out = format("select * from a left join b on a.id = b.id where a.x = 1");
        assert!(out.contains("LEFT JOIN"), "{out}");
        assert!(out.contains("FROM a"), "{out}");
        assert!(out.contains("WHERE"), "{out}");
    }

    #[test]
    fn subquery_kept_compact() {
        let out = format("select * from t where id in (select id from u where x = 1)");
        // 子查询在括号里，不应把外层 WHERE 的缩进搞乱
        assert!(out.contains("IN ("), "{out}");
        assert!(out.contains("SELECT id FROM u"), "{out}");
    }

    #[test]
    fn comments_preserved() {
        let out = format("-- 说明\nselect 1");
        assert!(out.contains("-- 说明"), "{out}");
    }

    #[test]
    fn multiple_statements() {
        let out = format("select 1; select 2;");
        assert_eq!(out.matches(';').count(), 2, "{out}");
        assert!(out.contains("SELECT 1;"));
        assert!(out.contains("SELECT 2;"));
    }

    #[test]
    fn empty_input() {
        assert_eq!(format(""), "");
        assert_eq!(format("   "), "   ");
    }

    #[test]
    fn idempotent() {
        let once = format("select a,b from t where x=1 and y=2");
        let twice = format(&once);
        assert_eq!(once, twice, "格式化应当幂等");
    }

    #[test]
    fn insert_values() {
        let out = format("insert into t (a, b) values (1, 2)");
        assert!(out.contains("INSERT INTO"), "{out}");
        assert!(out.contains("VALUES"), "{out}");
    }

    #[test]
    fn no_char_loss() {
        // 去掉空白并统一大小写后，字符序列应完全一致（格式化只动空白和关键字大小写）
        let src = "select a,b from t where x=1 and y='z'";
        let out = format(src);
        let norm = |s: &str| {
            s.chars()
                .filter(|c| !c.is_whitespace())
                .collect::<String>()
                .to_ascii_lowercase()
        };
        let a = norm(src);
        let b = norm(out.trim_end_matches(';'));
        assert_eq!(a, b, "格式化不应丢字符");
    }

    #[test]
    fn single_item_select_stays_inline() {
        assert_eq!(format("select 1"), "SELECT 1;");
        assert_eq!(
            format("select count(*) from t"),
            "SELECT COUNT(*)
FROM t;"
        );
    }

    #[test]
    fn where_condition_stays_on_clause_line() {
        let out = format("select a from t where x = 1");
        assert!(out.contains("WHERE x = 1"), "{out}");
    }
}
