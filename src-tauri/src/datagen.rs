//! 数据生成器（对齐 Navicat 的 Data Generation）。
//!
//! 40+ 种生成器，按列类型自动推荐，也可手动指定。
//!
//! 设计取舍：
//! - **不引入 faker crate**：中文姓名/地址/公司名需要中文语料，faker 的中文支持
//!   要么缺失要么体积巨大。这里用内置的小词表 + 组合规则，够用且可控。
//! - **确定性**：同一个 seed 生成同样的数据，方便复现问题。
//! - **纯函数**：`generate_value` 不碰数据库，便于单测。

use serde::{Deserialize, Serialize};

/// 生成器种类
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GenKind {
    /// 自增整数
    Sequence,
    /// 随机整数
    Integer,
    /// 随机小数
    Decimal,
    /// 日期时间
    DateTime,
    /// 布尔
    Boolean,
    /// 枚举（从给定列表里选）
    Enum,
    /// 定长/变长文本
    Text,
    /// UUID
    Uuid,
    /// 正则表达式
    Regex,
    /// 姓名
    PersonName,
    /// 性别
    Gender,
    /// 称谓
    Title,
    /// 婚姻状况
    MaritalStatus,
    /// 电话号码
    Phone,
    /// 电子邮箱
    Email,
    /// 职位名称
    JobTitle,
    /// 社交网络 ID
    SocialId,
    /// 支付方式
    PaymentMethod,
    /// 信用卡类型
    CardType,
    /// 信用卡卡号
    CardNumber,
    /// 信用卡有效期
    CardExpiry,
    /// 公司名称
    Company,
    /// 部门
    Department,
    /// 行业
    Industry,
    /// 地址
    Address,
    /// 城市
    City,
    /// 地区
    Region,
    /// 产品名称
    ProductName,
    /// 产品类别
    ProductCategory,
    /// 颜色
    Color,
    /// 尺寸
    Size,
    /// 重量单位
    WeightUnit,
    /// 条码
    Barcode,
    /// SKU
    Sku,
    /// IP 地址
    IpAddress,
    /// MAC 地址
    MacAddress,
    /// 文件路径
    FilePath,
    /// 文件名称
    FileName,
    /// 文件扩展名
    FileExt,
    /// 网址
    Url,
    /// 主机名
    Hostname,
    /// 外键（从另一张表取已有值）
    ForeignKey,
    /// 固定值
    Fixed,
    /// 空值
    Null,
}

impl GenKind {
    pub fn label(self) -> &'static str {
        match self {
            GenKind::Sequence => "序列",
            GenKind::Integer => "整数",
            GenKind::Decimal => "小数",
            GenKind::DateTime => "日期时间",
            GenKind::Boolean => "布尔",
            GenKind::Enum => "枚举",
            GenKind::Text => "文本",
            GenKind::Uuid => "UUID",
            GenKind::Regex => "正则",
            GenKind::PersonName => "姓名",
            GenKind::Gender => "性别",
            GenKind::Title => "称谓",
            GenKind::MaritalStatus => "婚姻状况",
            GenKind::Phone => "电话号码",
            GenKind::Email => "电子邮箱",
            GenKind::JobTitle => "职位名称",
            GenKind::SocialId => "社交网络 ID",
            GenKind::PaymentMethod => "支付方式",
            GenKind::CardType => "信用卡类型",
            GenKind::CardNumber => "信用卡卡号",
            GenKind::CardExpiry => "信用卡日期",
            GenKind::Company => "公司名称",
            GenKind::Department => "部门",
            GenKind::Industry => "行业",
            GenKind::Address => "地址",
            GenKind::City => "城市",
            GenKind::Region => "地区",
            GenKind::ProductName => "产品名称",
            GenKind::ProductCategory => "产品类别",
            GenKind::Color => "颜色",
            GenKind::Size => "尺寸",
            GenKind::WeightUnit => "重量单位",
            GenKind::Barcode => "条码",
            GenKind::Sku => "SKU",
            GenKind::IpAddress => "IP 地址",
            GenKind::MacAddress => "MAC 地址",
            GenKind::FilePath => "文件路径",
            GenKind::FileName => "文件名称",
            GenKind::FileExt => "文件扩展名",
            GenKind::Url => "网址",
            GenKind::Hostname => "主机名",
            GenKind::ForeignKey => "外键",
            GenKind::Fixed => "固定值",
            GenKind::Null => "空值",
        }
    }
}

/// 一列的生成配置
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct ColumnGen {
    pub column: String,
    pub kind: GenKind,
    /// 枚举候选 / 固定值 / 正则 / 外键来源
    #[serde(default)]
    pub args: Vec<String>,
    /// 最小值（整数/小数/日期偏移天数）
    #[serde(default)]
    pub min: Option<f64>,
    #[serde(default)]
    pub max: Option<f64>,
    /// 空值比例 0.0~1.0
    #[serde(default)]
    pub null_ratio: f64,
    /// 文本长度
    #[serde(default)]
    pub text_len: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(rename_all(deserialize = "camelCase"))]
pub struct GenSpec {
    pub rows: usize,
    pub columns: Vec<ColumnGen>,
    #[serde(default)]
    pub seed: u64,
}

/// 简易确定性随机数（xorshift64*），避免引入 rand 依赖
pub struct Rng(u64);

impl Rng {
    pub fn new(seed: u64) -> Self {
        Rng(if seed == 0 {
            0x9E37_79B9_7F4A_7C15
        } else {
            seed
        })
    }
    pub fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    /// [0, n)
    pub fn below(&mut self, n: usize) -> usize {
        if n == 0 {
            return 0;
        }
        (self.next_u64() % n as u64) as usize
    }
    pub fn pick<'a, T>(&mut self, list: &'a [T]) -> &'a T {
        &list[self.below(list.len())]
    }
    /// [lo, hi] 的整数
    pub fn range_i64(&mut self, lo: i64, hi: i64) -> i64 {
        if hi <= lo {
            return lo;
        }
        lo + (self.next_u64() % ((hi - lo + 1) as u64)) as i64
    }
    pub fn ratio(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / (1u64 << 53) as f64
    }
}

const SURNAMES: &[&str] = &[
    "王", "李", "张", "刘", "陈", "杨", "黄", "赵", "周", "吴", "徐", "孙", "马", "朱", "胡", "郭",
    "何", "高", "林", "罗", "郑", "梁", "谢", "宋", "唐", "许", "韩", "冯", "邓", "曹",
];
const GIVEN: &[&str] = &[
    "伟", "芳", "娜", "秀英", "敏", "静", "丽", "强", "磊", "军", "洋", "勇", "艳", "杰", "娟",
    "涛", "明", "超", "秀兰", "霞", "平", "刚", "桂英", "文", "辉", "建国", "晨", "欣", "宇", "浩",
];
const CITIES: &[&str] = &[
    "北京", "上海", "广州", "深圳", "杭州", "成都", "武汉", "西安", "南京", "重庆", "天津", "苏州",
    "长沙", "郑州", "青岛", "宁波", "厦门", "福州", "合肥", "昆明",
];
const REGIONS: &[&str] = &[
    "朝阳区",
    "海淀区",
    "浦东新区",
    "天河区",
    "南山区",
    "西湖区",
    "武侯区",
    "江汉区",
    "雁塔区",
    "鼓楼区",
    "渝北区",
    "和平区",
];
const STREETS: &[&str] = &[
    "中山路",
    "人民路",
    "解放路",
    "建设路",
    "长江路",
    "黄河路",
    "文化路",
    "科技路",
    "创业路",
    "望江路",
];
const COMPANIES: &[&str] = &[
    "鼎新", "华创", "云图", "智联", "天成", "恒信", "博远", "锐思", "嘉禾", "启明", "中科", "东方",
    "南方", "北方", "西部",
];
const COMPANY_SUFFIX: &[&str] = &[
    "科技有限公司",
    "信息技术有限公司",
    "网络科技有限公司",
    "数据服务有限公司",
    "贸易有限公司",
];
const DEPARTMENTS: &[&str] = &[
    "研发部",
    "产品部",
    "设计部",
    "市场部",
    "销售部",
    "运营部",
    "客服部",
    "财务部",
    "人力资源部",
    "法务部",
    "供应链部",
];
const INDUSTRIES: &[&str] = &[
    "互联网",
    "金融",
    "制造业",
    "零售",
    "医疗健康",
    "教育",
    "物流",
    "能源",
    "房地产",
    "传媒",
    "农业",
    "旅游",
];
const JOBS: &[&str] = &[
    "软件工程师",
    "高级软件工程师",
    "技术经理",
    "架构师",
    "产品经理",
    "UI 设计师",
    "数据分析师",
    "运维工程师",
    "测试工程师",
    "项目经理",
    "销售经理",
    "市场专员",
    "客服专员",
    "财务主管",
];
const PRODUCTS: &[&str] = &[
    "无线鼠标",
    "机械键盘",
    "显示器",
    "笔记本",
    "平板电脑",
    "耳机",
    "音箱",
    "摄像头",
    "路由器",
    "移动硬盘",
    "U 盘",
    "充电器",
    "数据线",
    "支架",
    "背包",
];
const PRODUCT_CATS: &[&str] = &[
    "电脑配件",
    "数码产品",
    "办公用品",
    "家用电器",
    "服装鞋帽",
    "食品饮料",
    "图书音像",
    "运动户外",
];
const COLORS: &[&str] = &[
    "红色", "橙色", "黄色", "绿色", "青色", "蓝色", "紫色", "黑色", "白色", "灰色", "粉色", "棕色",
];
const SIZES: &[&str] = &["XS", "S", "M", "L", "XL", "XXL", "XXXL"];
const WEIGHT_UNITS: &[&str] = &["mg", "g", "kg", "t", "oz", "lb"];
const CARD_TYPES: &[&str] = &[
    "Visa",
    "MasterCard",
    "American Express",
    "UnionPay",
    "JCB",
    "Discover",
];
const PAYMENTS: &[&str] = &[
    "支付宝",
    "微信支付",
    "银行卡",
    "信用卡",
    "货到付款",
    "余额支付",
];
const MARITAL: &[&str] = &["未婚", "已婚", "离异", "丧偶"];
const TITLES: &[&str] = &["先生", "女士", "小姐", "博士", "教授"];
const GENDERS: &[&str] = &["男", "女", "其他"];
const FILE_EXTS: &[&str] = &[
    "txt", "pdf", "docx", "xlsx", "png", "jpg", "zip", "csv", "json", "mp4", "log",
];
const FILE_DIRS: &[&str] = &[
    "/var/log",
    "/home/user",
    "C:/Users/Public",
    "/tmp",
    "/data",
    "/opt/app",
];
const TLDS: &[&str] = &["com", "cn", "net", "org", "io", "dev"];

fn hex(rng: &mut Rng, n: usize) -> String {
    const H: &[u8] = b"0123456789abcdef";
    (0..n).map(|_| H[rng.below(16)] as char).collect()
}

fn digits(rng: &mut Rng, n: usize) -> String {
    (0..n)
        .map(|_| char::from(b'0' + rng.below(10) as u8))
        .collect()
}

/// 生成一个值（返回字符串；NULL 由 null_ratio 单独处理）
pub fn generate_value(g: &ColumnGen, rng: &mut Rng, row: usize) -> String {
    match g.kind {
        GenKind::Sequence => {
            let start = g.min.unwrap_or(1.0) as i64;
            (start + row as i64).to_string()
        }
        GenKind::Integer => {
            let lo = g.min.unwrap_or(1.0) as i64;
            let hi = g.max.unwrap_or(1000.0) as i64;
            rng.range_i64(lo, hi).to_string()
        }
        GenKind::Decimal => {
            let lo = g.min.unwrap_or(0.0);
            let hi = g.max.unwrap_or(1000.0);
            let v = lo + (hi - lo) * rng.ratio();
            format!("{v:.2}")
        }
        GenKind::DateTime => {
            // 以 2024-01-01 为基准，min/max 是偏移天数
            let lo = g.min.unwrap_or(-365.0) as i64;
            let hi = g.max.unwrap_or(365.0) as i64;
            let day = rng.range_i64(lo, hi);
            let secs = rng.range_i64(0, 86399);
            let base = 1704067200i64; // 2024-01-01 00:00:00 UTC
            let ts = base + day * 86400 + secs;
            fmt_datetime(ts)
        }
        GenKind::Boolean => {
            if rng.below(2) == 0 {
                "0".into()
            } else {
                "1".into()
            }
        }
        GenKind::Enum => {
            if g.args.is_empty() {
                String::new()
            } else {
                rng.pick(&g.args).clone()
            }
        }
        GenKind::Text => {
            let n = g.text_len.unwrap_or(12);
            let chars: Vec<char> = "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789"
                .chars()
                .collect();
            (0..n).map(|_| *rng.pick(&chars)).collect()
        }
        GenKind::Uuid => format!(
            "{}-{}-{}-{}-{}",
            hex(rng, 8),
            hex(rng, 4),
            hex(rng, 4),
            hex(rng, 4),
            hex(rng, 12)
        ),
        GenKind::Regex => {
            // 只支持简化正则：字面量 + \d \w \s + [abc] + {n} + 常见量词
            let pat = g.args.first().cloned().unwrap_or_default();
            expand_regex(&pat, rng)
        }
        GenKind::PersonName => {
            let s = rng.pick(SURNAMES);
            let g1 = rng.pick(GIVEN);
            if rng.below(3) == 0 {
                let g2 = rng.pick(GIVEN);
                format!("{s}{g1}{g2}")
            } else {
                format!("{s}{g1}")
            }
        }
        GenKind::Gender => rng.pick(GENDERS).to_string(),
        GenKind::Title => rng.pick(TITLES).to_string(),
        GenKind::MaritalStatus => rng.pick(MARITAL).to_string(),
        GenKind::Phone => format!(
            "1{}{}",
            rng.pick(&["3", "5", "7", "8", "9"]),
            digits(rng, 9)
        ),
        GenKind::Email => {
            let user = format!("{}{}", hex(rng, 6), digits(rng, 2));
            let domain = rng.pick(&["example.com", "test.cn", "mail.com", "corp.net"]);
            format!("{user}@{domain}")
        }
        GenKind::JobTitle => rng.pick(JOBS).to_string(),
        GenKind::SocialId => format!("@{}{}", hex(rng, 5), digits(rng, 3)),
        GenKind::PaymentMethod => rng.pick(PAYMENTS).to_string(),
        GenKind::CardType => rng.pick(CARD_TYPES).to_string(),
        GenKind::CardNumber => {
            // Luhn 合法的 16 位卡号
            let mut d: Vec<u32> = (0..15).map(|_| rng.below(10) as u32).collect();
            d[0] = 4; // Visa 前缀
            let check = luhn_check(&d);
            d.push(check);
            d.iter().map(|x| x.to_string()).collect()
        }
        GenKind::CardExpiry => {
            let m = rng.range_i64(1, 12);
            let y = rng.range_i64(26, 32);
            format!("{m:02}/{y}")
        }
        GenKind::Company => {
            let a = rng.pick(COMPANIES);
            let b = rng.pick(CITIES);
            let c = rng.pick(COMPANY_SUFFIX);
            format!("{b}{a}{c}")
        }
        GenKind::Department => rng.pick(DEPARTMENTS).to_string(),
        GenKind::Industry => rng.pick(INDUSTRIES).to_string(),
        GenKind::Address => {
            let c = rng.pick(CITIES);
            let r = rng.pick(REGIONS);
            let s = rng.pick(STREETS);
            let n = rng.range_i64(1, 999);
            format!("{c}市{r}{s}{n}号")
        }
        GenKind::City => rng.pick(CITIES).to_string(),
        GenKind::Region => rng.pick(REGIONS).to_string(),
        GenKind::ProductName => {
            let a = rng.pick(&["智能", "便携", "专业", "迷你", "无线", "高清", "超薄"]);
            let b = rng.pick(PRODUCTS);
            format!("{a}{b}")
        }
        GenKind::ProductCategory => rng.pick(PRODUCT_CATS).to_string(),
        GenKind::Color => rng.pick(COLORS).to_string(),
        GenKind::Size => rng.pick(SIZES).to_string(),
        GenKind::WeightUnit => rng.pick(WEIGHT_UNITS).to_string(),
        GenKind::Barcode => format!("69{}", digits(rng, 11)),
        GenKind::Sku => format!(
            "{}-{}-{}",
            hex(rng, 3).to_uppercase(),
            digits(rng, 4),
            hex(rng, 2).to_uppercase()
        ),
        GenKind::IpAddress => format!(
            "{}.{}.{}.{}",
            rng.range_i64(1, 223),
            rng.range_i64(0, 255),
            rng.range_i64(0, 255),
            rng.range_i64(1, 254)
        ),
        GenKind::MacAddress => (0..6)
            .map(|_| format!("{:02X}", rng.below(256)))
            .collect::<Vec<_>>()
            .join(":"),
        GenKind::FilePath => {
            let d = rng.pick(FILE_DIRS);
            let n = format!("{}{}", hex(rng, 6), rng.below(100));
            let e = rng.pick(FILE_EXTS);
            format!("{d}/{n}.{e}")
        }
        GenKind::FileName => format!("{}{}", hex(rng, 8), rng.below(100)),
        GenKind::FileExt => rng.pick(FILE_EXTS).to_string(),
        GenKind::Url => {
            let host = format!("{}{}", hex(rng, 5), rng.below(100));
            let tld = rng.pick(TLDS);
            format!("https://{host}.{tld}/{}", hex(rng, 4))
        }
        GenKind::Hostname => format!("{}-{:02}.local", hex(rng, 4), rng.below(100)),
        GenKind::ForeignKey => {
            if g.args.is_empty() {
                String::new()
            } else {
                rng.pick(&g.args).clone()
            }
        }
        GenKind::Fixed => g.args.first().cloned().unwrap_or_default(),
        GenKind::Null => String::new(),
    }
}

/// Luhn 校验位
fn luhn_check(digits: &[u32]) -> u32 {
    let mut sum = 0u32;
    let mut double = true;
    for &d in digits.iter().rev() {
        let mut v = d;
        if double {
            v *= 2;
            if v > 9 {
                v -= 9;
            }
        }
        sum += v;
        double = !double;
    }
    (10 - (sum % 10)) % 10
}

/// 简化正则展开：支持字面量、\d \w \s、[abc]、[a-z]、{n}、{n,m}、+ * ?
pub fn expand_regex(pat: &str, rng: &mut Rng) -> String {
    let chars: Vec<char> = pat.chars().collect();
    let n = chars.len();
    let mut i = 0usize;
    let mut out = String::new();

    while i < n {
        let c = chars[i];
        // 解析一个「原子」
        let atom: Option<Vec<char>> = if c == '\\' && i + 1 < n {
            i += 2;
            Some(match chars[i - 1] {
                'd' => ('0'..='9').collect(),
                'w' => ('a'..='z')
                    .chain('A'..='Z')
                    .chain('0'..='9')
                    .chain('_'..='_')
                    .collect(),
                's' => vec![' '],
                other => vec![other],
            })
        } else if c == '[' {
            let mut set = Vec::new();
            i += 1;
            while i < n && chars[i] != ']' {
                if i + 2 < n && chars[i + 1] == '-' && chars[i + 2] != ']' {
                    let (a, b) = (chars[i], chars[i + 2]);
                    set.extend(a..=b);
                    i += 3;
                } else {
                    set.push(chars[i]);
                    i += 1;
                }
            }
            i += 1; // 跳过 ]
            Some(set)
        } else if c == '(' || c == ')' || c == '^' || c == '$' {
            i += 1;
            None
        } else {
            i += 1;
            Some(vec![c])
        };

        let Some(set) = atom else { continue };
        if set.is_empty() {
            continue;
        }

        // 解析量词
        let (lo, hi) = if i < n {
            match chars[i] {
                '{' => {
                    let mut j = i + 1;
                    let mut a = String::new();
                    while j < n && chars[j] != '}' && chars[j] != ',' {
                        a.push(chars[j]);
                        j += 1;
                    }
                    let mut b = a.clone();
                    if j < n && chars[j] == ',' {
                        j += 1;
                        b.clear();
                        while j < n && chars[j] != '}' {
                            b.push(chars[j]);
                            j += 1;
                        }
                    }
                    if j < n {
                        j += 1;
                    }
                    i = j;
                    let lo: usize = a.parse().unwrap_or(1);
                    let hi: usize = b.parse().unwrap_or(lo);
                    (lo, hi.max(lo))
                }
                '+' => {
                    i += 1;
                    (1, 8)
                }
                '*' => {
                    i += 1;
                    (0, 8)
                }
                '?' => {
                    i += 1;
                    (0, 1)
                }
                _ => (1, 1),
            }
        } else {
            (1, 1)
        };

        let count = if hi == lo {
            lo
        } else {
            rng.range_i64(lo as i64, hi as i64) as usize
        };
        for _ in 0..count {
            out.push(*rng.pick(&set));
        }
    }
    out
}

/// 时间戳 -> "YYYY-MM-DD HH:MM:SS"（UTC，不依赖 chrono 的本地时区）
fn fmt_datetime(ts: i64) -> String {
    let days = ts.div_euclid(86400);
    let secs = ts.rem_euclid(86400);
    let (y, m, d) = civil_from_days(days);
    format!(
        "{y:04}-{m:02}-{d:02} {:02}:{:02}:{:02}",
        secs / 3600,
        (secs % 3600) / 60,
        secs % 60
    )
}

/// Howard Hinnant 的 days -> civil date 算法
fn civil_from_days(z: i64) -> (i64, u32, u32) {
    let z = z + 719468;
    let era = if z >= 0 { z } else { z - 146096 } / 146097;
    let doe = (z - era * 146097) as u64;
    let yoe = (doe - doe / 1460 + doe / 36524 - doe / 146096) / 365;
    let y = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = (doy - (153 * mp + 2) / 5 + 1) as u32;
    let m = if mp < 10 { mp + 3 } else { mp - 9 } as u32;
    (if m <= 2 { y + 1 } else { y }, m, d)
}

/// 按列类型推荐生成器
pub fn suggest_kind(type_name: &str, column: &str) -> GenKind {
    let t = type_name.to_lowercase();
    let c = column.to_lowercase();

    // 先按列名猜（列名比类型更能说明语义）
    if c.contains("email") || c.contains("mail") {
        return GenKind::Email;
    }
    if c.contains("phone") || c.contains("mobile") || c.contains("tel") {
        return GenKind::Phone;
    }
    if c.contains("name") && (c.contains("user") || c.contains("person") || c.contains("customer"))
    {
        return GenKind::PersonName;
    }
    if c == "name" || c.ends_with("_name") {
        return GenKind::PersonName;
    }
    if c.contains("city") {
        return GenKind::City;
    }
    if c.contains("address") || c.contains("addr") {
        return GenKind::Address;
    }
    if c.contains("company") || c.contains("corp") {
        return GenKind::Company;
    }
    if c.contains("url") || c.contains("link") || c.contains("website") {
        return GenKind::Url;
    }
    if c.contains("ip") && !c.contains("zip") {
        return GenKind::IpAddress;
    }
    if c.contains("mac") {
        return GenKind::MacAddress;
    }
    if c.contains("uuid") || c.contains("guid") {
        return GenKind::Uuid;
    }
    if c.contains("price") || c.contains("amount") || c.contains("total") {
        return GenKind::Decimal;
    }
    if c.contains("qty") || c.contains("count") || c.contains("age") || c.contains("num") {
        return GenKind::Integer;
    }
    if c.contains("status") || c.contains("state") || c.contains("type") || c.contains("kind") {
        return GenKind::Enum;
    }
    if c.ends_with("_at") || c.contains("time") || c.contains("date") {
        return GenKind::DateTime;
    }
    if c.contains("desc") || c.contains("remark") || c.contains("note") || c.contains("comment") {
        return GenKind::Text;
    }

    // 再按类型
    if t.contains("uuid") {
        return GenKind::Uuid;
    }
    // MySQL 的 tinyint(1) 是布尔
    if t.contains("bool") || t.contains("bit") || t.replace(' ', "") == "tinyint(1)" {
        return GenKind::Boolean;
    }
    if t.contains("timestamp") || t.contains("datetime") || t.contains("date") {
        return GenKind::DateTime;
    }
    if t.contains("decimal")
        || t.contains("numeric")
        || t.contains("float")
        || t.contains("double")
        || t.contains("real")
        || t.contains("money")
    {
        return GenKind::Decimal;
    }
    if t.contains("int") || t.contains("serial") {
        return GenKind::Integer;
    }
    if t.contains("char") || t.contains("text") || t.contains("clob") {
        return GenKind::Text;
    }
    GenKind::Text
}

/// 生成整批数据
pub fn generate(spec: &GenSpec) -> Vec<Vec<String>> {
    let mut rng = Rng::new(spec.seed);
    let mut out = Vec::with_capacity(spec.rows);
    for row in 0..spec.rows {
        let mut line = Vec::with_capacity(spec.columns.len());
        for g in &spec.columns {
            // 空值比例
            if g.null_ratio > 0.0 && rng.ratio() < g.null_ratio {
                line.push(String::new());
                continue;
            }
            if g.kind == GenKind::Null {
                line.push(String::new());
                continue;
            }
            line.push(generate_value(g, &mut rng, row));
        }
        out.push(line);
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    fn col(kind: GenKind) -> ColumnGen {
        ColumnGen {
            column: "c".into(),
            kind,
            args: vec![],
            min: None,
            max: None,
            null_ratio: 0.0,
            text_len: None,
        }
    }

    #[test]
    fn rng_is_deterministic() {
        let mut a = Rng::new(42);
        let mut b = Rng::new(42);
        for _ in 0..20 {
            assert_eq!(a.next_u64(), b.next_u64());
        }
    }

    #[test]
    fn rng_different_seeds_differ() {
        let mut a = Rng::new(1);
        let mut b = Rng::new(2);
        assert_ne!(a.next_u64(), b.next_u64());
    }

    #[test]
    fn rng_zero_seed_works() {
        let mut a = Rng::new(0);
        assert_ne!(a.next_u64(), 0);
    }

    #[test]
    fn sequence_counts_up() {
        let g = col(GenKind::Sequence);
        let mut rng = Rng::new(1);
        assert_eq!(generate_value(&g, &mut rng, 0), "1");
        assert_eq!(generate_value(&g, &mut rng, 5), "6");
    }

    #[test]
    fn sequence_honors_min() {
        let mut g = col(GenKind::Sequence);
        g.min = Some(100.0);
        let mut rng = Rng::new(1);
        assert_eq!(generate_value(&g, &mut rng, 0), "100");
    }

    #[test]
    fn integer_in_range() {
        let mut g = col(GenKind::Integer);
        g.min = Some(5.0);
        g.max = Some(10.0);
        let mut rng = Rng::new(7);
        for _ in 0..50 {
            let v: i64 = generate_value(&g, &mut rng, 0).parse().unwrap();
            assert!((5..=10).contains(&v), "v = {v}");
        }
    }

    #[test]
    fn decimal_has_two_places() {
        let g = col(GenKind::Decimal);
        let mut rng = Rng::new(3);
        let v = generate_value(&g, &mut rng, 0);
        assert_eq!(v.split('.').nth(1).map(|s| s.len()), Some(2), "v = {v}");
    }

    #[test]
    fn datetime_format() {
        let g = col(GenKind::DateTime);
        let mut rng = Rng::new(5);
        let v = generate_value(&g, &mut rng, 0);
        assert_eq!(v.len(), 19, "v = {v}");
        assert_eq!(&v[4..5], "-");
        assert_eq!(&v[10..11], " ");
    }

    #[test]
    fn boolean_is_0_or_1() {
        let g = col(GenKind::Boolean);
        let mut rng = Rng::new(9);
        for _ in 0..20 {
            let v = generate_value(&g, &mut rng, 0);
            assert!(v == "0" || v == "1", "v = {v}");
        }
    }

    #[test]
    fn enum_picks_from_args() {
        let mut g = col(GenKind::Enum);
        g.args = vec!["a".into(), "b".into()];
        let mut rng = Rng::new(11);
        for _ in 0..20 {
            let v = generate_value(&g, &mut rng, 0);
            assert!(v == "a" || v == "b");
        }
    }

    #[test]
    fn enum_empty_args_gives_empty() {
        let g = col(GenKind::Enum);
        let mut rng = Rng::new(1);
        assert_eq!(generate_value(&g, &mut rng, 0), "");
    }

    #[test]
    fn text_respects_len() {
        let mut g = col(GenKind::Text);
        g.text_len = Some(7);
        let mut rng = Rng::new(13);
        assert_eq!(generate_value(&g, &mut rng, 0).chars().count(), 7);
    }

    #[test]
    fn uuid_shape() {
        let g = col(GenKind::Uuid);
        let mut rng = Rng::new(17);
        let v = generate_value(&g, &mut rng, 0);
        let parts: Vec<_> = v.split('-').collect();
        assert_eq!(parts.len(), 5);
        assert_eq!(parts[0].len(), 8);
        assert_eq!(parts[4].len(), 12);
    }

    #[test]
    fn regex_digit_class() {
        let mut g = col(GenKind::Regex);
        g.args = vec![r"\d{4}".into()];
        let mut rng = Rng::new(19);
        let v = generate_value(&g, &mut rng, 0);
        assert_eq!(v.len(), 4);
        assert!(v.chars().all(|c| c.is_ascii_digit()), "v = {v}");
    }

    #[test]
    fn regex_char_class() {
        let mut g = col(GenKind::Regex);
        g.args = vec!["[A-Z]{3}".into()];
        let mut rng = Rng::new(23);
        let v = generate_value(&g, &mut rng, 0);
        assert_eq!(v.len(), 3);
        assert!(v.chars().all(|c| c.is_ascii_uppercase()), "v = {v}");
    }

    #[test]
    fn regex_range_class() {
        let mut g = col(GenKind::Regex);
        g.args = vec!["[a-c]{2}".into()];
        let mut rng = Rng::new(29);
        let v = generate_value(&g, &mut rng, 0);
        assert_eq!(v.len(), 2);
        assert!(v.chars().all(|c| ('a'..='c').contains(&c)), "v = {v}");
    }

    #[test]
    fn regex_plus_quantifier() {
        let mut g = col(GenKind::Regex);
        g.args = vec![r"\d+".into()];
        let mut rng = Rng::new(31);
        let v = generate_value(&g, &mut rng, 0);
        assert!(!v.is_empty() && v.len() <= 8, "v = {v}");
    }

    #[test]
    fn regex_literal_passthrough() {
        let mut g = col(GenKind::Regex);
        g.args = vec!["ABC".into()];
        let mut rng = Rng::new(37);
        assert_eq!(generate_value(&g, &mut rng, 0), "ABC");
    }

    #[test]
    fn regex_empty_pattern() {
        let g = col(GenKind::Regex);
        let mut rng = Rng::new(41);
        assert_eq!(generate_value(&g, &mut rng, 0), "");
    }

    #[test]
    fn person_name_is_chinese() {
        let g = col(GenKind::PersonName);
        let mut rng = Rng::new(43);
        let v = generate_value(&g, &mut rng, 0);
        assert!(v.chars().count() >= 2, "v = {v}");
        assert!(v.chars().all(|c| !c.is_ascii()), "应为中文，v = {v}");
    }

    #[test]
    fn phone_is_11_digits() {
        let g = col(GenKind::Phone);
        let mut rng = Rng::new(47);
        let v = generate_value(&g, &mut rng, 0);
        assert_eq!(v.len(), 11, "v = {v}");
        assert!(v.starts_with('1'));
        assert!(v.chars().all(|c| c.is_ascii_digit()));
    }

    #[test]
    fn email_has_at() {
        let g = col(GenKind::Email);
        let mut rng = Rng::new(53);
        let v = generate_value(&g, &mut rng, 0);
        assert!(v.contains('@'), "v = {v}");
        assert!(v.contains('.'));
    }

    #[test]
    fn card_number_passes_luhn() {
        let g = col(GenKind::CardNumber);
        let mut rng = Rng::new(59);
        for _ in 0..10 {
            let v = generate_value(&g, &mut rng, 0);
            assert_eq!(v.len(), 16, "v = {v}");
            let ds: Vec<u32> = v.chars().map(|c| c.to_digit(10).unwrap()).collect();
            // 验证 Luhn：把校验位去掉重新算，应该等于最后一位
            let expect = luhn_check(&ds[..15]);
            assert_eq!(ds[15], expect, "Luhn 校验失败: {v}");
        }
    }

    #[test]
    fn card_expiry_shape() {
        let g = col(GenKind::CardExpiry);
        let mut rng = Rng::new(61);
        let v = generate_value(&g, &mut rng, 0);
        assert_eq!(v.len(), 5, "v = {v}");
        assert_eq!(&v[2..3], "/");
    }

    #[test]
    fn ip_is_valid_shape() {
        let g = col(GenKind::IpAddress);
        let mut rng = Rng::new(67);
        for _ in 0..20 {
            let v = generate_value(&g, &mut rng, 0);
            let parts: Vec<u32> = v.split('.').map(|p| p.parse().unwrap()).collect();
            assert_eq!(parts.len(), 4);
            assert!(parts.iter().all(|&x| x <= 255), "v = {v}");
        }
    }

    #[test]
    fn mac_has_six_groups() {
        let g = col(GenKind::MacAddress);
        let mut rng = Rng::new(71);
        let v = generate_value(&g, &mut rng, 0);
        assert_eq!(v.split(':').count(), 6, "v = {v}");
    }

    #[test]
    fn barcode_starts_with_69() {
        let g = col(GenKind::Barcode);
        let mut rng = Rng::new(73);
        let v = generate_value(&g, &mut rng, 0);
        assert!(v.starts_with("69"), "v = {v}");
        assert_eq!(v.len(), 13);
    }

    #[test]
    fn url_starts_with_https() {
        let g = col(GenKind::Url);
        let mut rng = Rng::new(79);
        assert!(generate_value(&g, &mut rng, 0).starts_with("https://"));
    }

    #[test]
    fn address_contains_city() {
        let g = col(GenKind::Address);
        let mut rng = Rng::new(83);
        let v = generate_value(&g, &mut rng, 0);
        assert!(v.contains('市'), "v = {v}");
        assert!(v.contains('号'), "v = {v}");
    }

    #[test]
    fn fixed_returns_arg() {
        let mut g = col(GenKind::Fixed);
        g.args = vec!["X".into()];
        let mut rng = Rng::new(89);
        assert_eq!(generate_value(&g, &mut rng, 0), "X");
    }

    #[test]
    fn foreign_key_picks_from_args() {
        let mut g = col(GenKind::ForeignKey);
        g.args = vec!["1".into(), "2".into()];
        let mut rng = Rng::new(97);
        let v = generate_value(&g, &mut rng, 0);
        assert!(v == "1" || v == "2");
    }

    #[test]
    fn null_kind_gives_empty() {
        let g = col(GenKind::Null);
        let mut rng = Rng::new(101);
        assert_eq!(generate_value(&g, &mut rng, 0), "");
    }

    #[test]
    fn all_kinds_produce_something() {
        // 除 Null / 空 args 的 Enum/ForeignKey/Regex 外，都应该产出非空
        let kinds = [
            GenKind::Sequence,
            GenKind::Integer,
            GenKind::Decimal,
            GenKind::DateTime,
            GenKind::Boolean,
            GenKind::Text,
            GenKind::Uuid,
            GenKind::PersonName,
            GenKind::Gender,
            GenKind::Title,
            GenKind::MaritalStatus,
            GenKind::Phone,
            GenKind::Email,
            GenKind::JobTitle,
            GenKind::SocialId,
            GenKind::PaymentMethod,
            GenKind::CardType,
            GenKind::CardNumber,
            GenKind::CardExpiry,
            GenKind::Company,
            GenKind::Department,
            GenKind::Industry,
            GenKind::Address,
            GenKind::City,
            GenKind::Region,
            GenKind::ProductName,
            GenKind::ProductCategory,
            GenKind::Color,
            GenKind::Size,
            GenKind::WeightUnit,
            GenKind::Barcode,
            GenKind::Sku,
            GenKind::IpAddress,
            GenKind::MacAddress,
            GenKind::FilePath,
            GenKind::FileName,
            GenKind::FileExt,
            GenKind::Url,
            GenKind::Hostname,
        ];
        let mut rng = Rng::new(103);
        for k in kinds {
            let v = generate_value(&col(k), &mut rng, 0);
            assert!(!v.is_empty(), "{:?} 产出了空值", k);
        }
    }

    #[test]
    fn generate_batch_shape() {
        let spec = GenSpec {
            rows: 5,
            columns: vec![col(GenKind::Sequence), col(GenKind::PersonName)],
            seed: 7,
        };
        let rows = generate(&spec);
        assert_eq!(rows.len(), 5);
        assert!(rows.iter().all(|r| r.len() == 2));
        assert_eq!(rows[0][0], "1");
        assert_eq!(rows[4][0], "5");
    }

    #[test]
    fn generate_is_deterministic() {
        let spec = GenSpec {
            rows: 10,
            columns: vec![col(GenKind::PersonName), col(GenKind::Email)],
            seed: 12345,
        };
        assert_eq!(generate(&spec), generate(&spec));
    }

    #[test]
    fn generate_null_ratio() {
        let mut g = col(GenKind::Integer);
        g.null_ratio = 1.0;
        let spec = GenSpec {
            rows: 20,
            columns: vec![g],
            seed: 1,
        };
        let rows = generate(&spec);
        assert!(rows.iter().all(|r| r[0].is_empty()), "null_ratio=1 应全空");
    }

    #[test]
    fn generate_zero_rows() {
        let spec = GenSpec {
            rows: 0,
            columns: vec![col(GenKind::Integer)],
            seed: 1,
        };
        assert!(generate(&spec).is_empty());
    }

    #[test]
    fn generate_no_columns() {
        let spec = GenSpec {
            rows: 3,
            columns: vec![],
            seed: 1,
        };
        let rows = generate(&spec);
        assert_eq!(rows.len(), 3);
        assert!(rows.iter().all(|r| r.is_empty()));
    }

    #[test]
    fn suggest_email_by_column_name() {
        assert_eq!(suggest_kind("varchar(100)", "email"), GenKind::Email);
        assert_eq!(suggest_kind("varchar(100)", "user_email"), GenKind::Email);
    }

    #[test]
    fn suggest_phone_by_column_name() {
        assert_eq!(suggest_kind("varchar(20)", "phone"), GenKind::Phone);
        assert_eq!(suggest_kind("varchar(20)", "mobile"), GenKind::Phone);
    }

    #[test]
    fn suggest_name_by_column_name() {
        assert_eq!(suggest_kind("varchar(50)", "name"), GenKind::PersonName);
        assert_eq!(
            suggest_kind("varchar(50)", "user_name"),
            GenKind::PersonName
        );
    }

    #[test]
    fn suggest_price_is_decimal() {
        assert_eq!(suggest_kind("decimal(10,2)", "price"), GenKind::Decimal);
        assert_eq!(suggest_kind("decimal(10,2)", "amount"), GenKind::Decimal);
    }

    #[test]
    fn suggest_status_is_enum() {
        assert_eq!(suggest_kind("varchar(20)", "status"), GenKind::Enum);
    }

    #[test]
    fn suggest_by_type_when_name_neutral() {
        assert_eq!(suggest_kind("int", "x"), GenKind::Integer);
        assert_eq!(suggest_kind("bigint", "x"), GenKind::Integer);
        assert_eq!(suggest_kind("varchar(10)", "x"), GenKind::Text);
        assert_eq!(suggest_kind("datetime", "x"), GenKind::DateTime);
        assert_eq!(suggest_kind("tinyint(1)", "x"), GenKind::Boolean);
        assert_eq!(suggest_kind("uuid", "x"), GenKind::Uuid);
    }

    #[test]
    fn suggest_falls_back_to_text() {
        assert_eq!(suggest_kind("weirdtype", "zzz"), GenKind::Text);
    }

    #[test]
    fn civil_from_days_epoch() {
        // 1970-01-01
        assert_eq!(civil_from_days(0), (1970, 1, 1));
    }

    #[test]
    fn civil_from_days_known_date() {
        // 2024-01-01 = 19723 天
        assert_eq!(civil_from_days(19723), (2024, 1, 1));
    }

    #[test]
    fn fmt_datetime_epoch() {
        assert_eq!(fmt_datetime(0), "1970-01-01 00:00:00");
    }

    #[test]
    fn fmt_datetime_known() {
        assert_eq!(fmt_datetime(1704067200), "2024-01-01 00:00:00");
    }

    #[test]
    fn luhn_known_visa() {
        // 4111111111111111 是合法测试卡号
        let ds: Vec<u32> = "4111111111111111"
            .chars()
            .map(|c| c.to_digit(10).unwrap())
            .collect();
        assert_eq!(luhn_check(&ds[..15]), ds[15]);
    }

    #[test]
    fn kind_labels_non_empty() {
        let kinds = [
            GenKind::Sequence,
            GenKind::PersonName,
            GenKind::CardNumber,
            GenKind::Null,
        ];
        for k in kinds {
            assert!(!k.label().is_empty());
        }
    }
}
