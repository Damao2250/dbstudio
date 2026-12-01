//! BI 工作区 / 仪表板（对齐 Navicat 的 BI Workspace）。
//!
//! 一个仪表板 = 一组图表卡片，每张卡片有自己的数据源 SQL、图表类型、
//! 位置尺寸、配色。整个仪表板存本地 `ui_state`（JSON）。
//!
//! 设计取舍：
//! - **图表数据由前端执行 SQL 后整形**（复用已有的 `chart.ts`），
//!   后端只负责仪表板文档的增删改查 + 数据快照刷新。
//! - **布局用 12 列栅格**（和常见 BI 工具一致），卡片有 `w`/`h` 单位格。
//! - **刷新策略**：手动 / 打开时 / 定时（秒）。定时刷新由前端 setInterval 驱动，
//!   后端不跑后台任务——避免应用关闭后还在跑。

use serde::{Deserialize, Serialize};

use crate::error::{AppError, Result};
use crate::store::Store;

/// 图表类型（比 ChartView 的 4 种更全，对齐 Navicat BI）
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WidgetKind {
    Bar,
    StackedBar,
    HorizontalBar,
    Line,
    Area,
    Pie,
    Donut,
    Scatter,
    Radar,
    Funnel,
    Gauge,
    Table,
    Kpi,
    Text,
    Waterfall,
    Hurricane,
    Combo,
    Heatmap,
    Treemap,
    Pivot,
    Image,
    Shape,
}

impl WidgetKind {
    pub fn label(self) -> &'static str {
        match self {
            WidgetKind::Bar => "柱状图",
            WidgetKind::StackedBar => "堆叠柱状图",
            WidgetKind::HorizontalBar => "条形图",
            WidgetKind::Line => "折线图",
            WidgetKind::Area => "面积图",
            WidgetKind::Pie => "饼图",
            WidgetKind::Donut => "环形图",
            WidgetKind::Scatter => "散点图",
            WidgetKind::Radar => "雷达图",
            WidgetKind::Funnel => "漏斗图",
            WidgetKind::Gauge => "仪表盘",
            WidgetKind::Table => "表格",
            WidgetKind::Kpi => "指标卡",
            WidgetKind::Text => "文本",
            WidgetKind::Waterfall => "瀑布图",
            WidgetKind::Hurricane => "飓风图",
            WidgetKind::Combo => "组合图",
            WidgetKind::Heatmap => "热图",
            WidgetKind::Treemap => "树状图",
            WidgetKind::Pivot => "数据透视表",
            WidgetKind::Image => "图片",
            WidgetKind::Shape => "形状",
        }
    }
}

/// 刷新策略
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RefreshMode {
    /// 只手动刷新
    Manual,
    /// 打开仪表板时刷新
    OnOpen,
    /// 定时刷新（配合 interval_secs）
    Interval,
}

/// 一张图表卡片
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Widget {
    pub id: String,
    pub title: String,
    pub kind: WidgetKind,
    /// 数据源 SQL（返回两列：标签 + 数值；或三列：标签 + 系列 + 数值）
    #[serde(default)]
    pub sql: String,
    /// 用哪个连接执行
    #[serde(default)]
    pub conn_id: String,
    /// 栅格位置（12 列）
    #[serde(default)]
    pub x: u32,
    #[serde(default)]
    pub y: u32,
    #[serde(default = "default_w")]
    pub w: u32,
    #[serde(default = "default_h")]
    pub h: u32,
    /// 配色方案名
    #[serde(default)]
    pub palette: String,
    /// 文本卡片的正文
    #[serde(default)]
    pub text: String,
    /// KPI 卡片的前缀/后缀
    #[serde(default)]
    pub prefix: String,
    #[serde(default)]
    pub suffix: String,
    /// 日期标签格式（如 `%Y-%m-%d`），空 = 原样显示
    #[serde(default)]
    pub date_format: String,
    /// 是否显示图例
    #[serde(default = "default_true")]
    pub show_legend: bool,
    /// 是否显示网格线
    #[serde(default = "default_true")]
    pub show_grid: bool,
    /// 图片卡片的 URL / 本地路径
    #[serde(default)]
    pub image: String,
    /// 形状卡片的形状：rect / ellipse / line
    #[serde(default)]
    pub shape: String,
    /// 所属页面（从 0 开始）
    #[serde(default)]
    pub page: u32,
}

fn default_true() -> bool {
    true
}

fn default_w() -> u32 {
    6
}
fn default_h() -> u32 {
    4
}

/// 仪表板控件（文本 / 数字 / 日期 / 下拉）
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DashboardControl {
    pub name: String,
    #[serde(default)]
    pub label: String,
    /// text / number / date / select
    #[serde(default = "default_control_kind")]
    pub kind: String,
    #[serde(default)]
    pub default: String,
    #[serde(default)]
    pub options: Vec<String>,
}

fn default_control_kind() -> String {
    "text".into()
}

/// 一个仪表板
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Dashboard {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
    #[serde(default)]
    pub widgets: Vec<Widget>,
    #[serde(default = "default_refresh")]
    pub refresh: RefreshMode,
    #[serde(default = "default_interval")]
    pub interval_secs: u64,
    /// 主题：dark / light
    #[serde(default)]
    pub theme: String,
    /// 页面名称列表；空 = 单页
    #[serde(default)]
    pub pages: Vec<String>,
    /// 仪表板控件
    #[serde(default)]
    pub controls: Vec<DashboardControl>,
    pub updated_at: u64,
}

fn default_interval() -> u64 {
    60
}

fn default_refresh() -> RefreshMode {
    RefreshMode::Manual
}

/// 校验栅格位置：不能超出 12 列，宽高至少 1
pub fn normalize(w: &mut Widget) {
    w.w = w.w.clamp(1, 12);
    w.h = w.h.clamp(1, 40);
    if w.x + w.w > 12 {
        w.x = 12u32.saturating_sub(w.w);
    }
    if w.title.trim().is_empty() {
        w.title = w.kind.label().to_string();
    }
}

/// 检测卡片重叠（用于前端提示）
pub fn overlaps(a: &Widget, b: &Widget) -> bool {
    if a.id == b.id {
        return false;
    }
    let ax2 = a.x + a.w;
    let ay2 = a.y + a.h;
    let bx2 = b.x + b.w;
    let by2 = b.y + b.h;
    a.x < bx2 && b.x < ax2 && a.y < by2 && b.y < ay2
}

/// 自动排布：按顺序从左到右、从上到下摆放，避免重叠
pub fn auto_arrange(widgets: &mut [Widget]) {
    const COLS: u32 = 12;
    let mut cx = 0u32;
    let mut cy = 0u32;
    let mut row_h = 0u32;
    for w in widgets.iter_mut() {
        normalize(w);
        if cx + w.w > COLS {
            cx = 0;
            cy += row_h;
            row_h = 0;
        }
        w.x = cx;
        w.y = cy;
        cx += w.w;
        row_h = row_h.max(w.h);
    }
}

const STORE_KEY: &str = "dashboards";

pub fn load_all(store: &Store) -> Vec<Dashboard> {
    store
        .get_ui_state(STORE_KEY)
        .ok()
        .flatten()
        .and_then(|s| serde_json::from_str::<Vec<Dashboard>>(&s).ok())
        .unwrap_or_default()
}

fn persist(store: &Store, all: &[Dashboard]) -> Result<()> {
    let json = serde_json::to_string(all).map_err(|e| AppError::msg(format!("序列化失败：{e}")))?;
    store.set_ui_state(STORE_KEY, &json)
}

pub fn save(store: &Store, mut d: Dashboard) -> Result<Dashboard> {
    if d.name.trim().is_empty() {
        return Err(AppError::msg("仪表板名不能为空"));
    }
    for w in &mut d.widgets {
        normalize(w);
    }
    d.updated_at = now_secs();
    let mut all = load_all(store);
    match all.iter_mut().find(|x| x.id == d.id) {
        Some(slot) => *slot = d.clone(),
        None => all.push(d.clone()),
    }
    persist(store, &all)?;
    Ok(d)
}

pub fn delete(store: &Store, id: &str) -> Result<()> {
    let mut all = load_all(store);
    all.retain(|d| d.id != id);
    persist(store, &all)
}

pub fn duplicate(store: &Store, id: &str) -> Result<Dashboard> {
    let all = load_all(store);
    let src = all
        .iter()
        .find(|d| d.id == id)
        .ok_or_else(|| AppError::msg("仪表板不存在"))?;
    let mut copy = src.clone();
    copy.id = uuid::Uuid::new_v4().to_string();
    copy.name = format!("{} 副本", src.name);
    for w in &mut copy.widgets {
        w.id = uuid::Uuid::new_v4().to_string();
    }
    save(store, copy)
}

fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// 内置配色方案（前端按名字取色）
pub fn palettes() -> Vec<(&'static str, Vec<&'static str>)> {
    vec![
        (
            "default",
            vec![
                "#4c8dff", "#4ec9b0", "#dcdcaa", "#ce9178", "#c586c0", "#9cdcfe",
            ],
        ),
        (
            "warm",
            vec![
                "#e06c75", "#e5c07b", "#d19a66", "#98c379", "#56b6c2", "#c678dd",
            ],
        ),
        (
            "cool",
            vec![
                "#61afef", "#56b6c2", "#98c379", "#c678dd", "#abb2bf", "#5c6370",
            ],
        ),
        (
            "mono",
            vec![
                "#ffffff", "#d0d0d0", "#a0a0a0", "#787878", "#505050", "#303030",
            ],
        ),
    ]
}

#[cfg(test)]
mod tests {
    use super::*;

    fn w(id: &str, x: u32, y: u32, ww: u32, hh: u32) -> Widget {
        Widget {
            id: id.into(),
            title: id.into(),
            kind: WidgetKind::Bar,
            sql: String::new(),
            conn_id: String::new(),
            x,
            y,
            w: ww,
            h: hh,
            palette: String::new(),
            text: String::new(),
            prefix: String::new(),
            suffix: String::new(),
            date_format: String::new(),
            show_legend: true,
            show_grid: true,
            image: String::new(),
            shape: String::new(),
            page: 0,
        }
    }

    #[test]
    fn widget_kind_labels() {
        assert_eq!(WidgetKind::Bar.label(), "柱状图");
        assert_eq!(WidgetKind::Kpi.label(), "指标卡");
        assert_eq!(WidgetKind::Donut.label(), "环形图");
        assert_eq!(WidgetKind::Waterfall.label(), "瀑布图");
        assert_eq!(WidgetKind::Hurricane.label(), "飓风图");
        assert_eq!(WidgetKind::Combo.label(), "组合图");
        assert_eq!(WidgetKind::Heatmap.label(), "热图");
        assert_eq!(WidgetKind::Treemap.label(), "树状图");
        assert_eq!(WidgetKind::Pivot.label(), "数据透视表");
        assert_eq!(WidgetKind::Image.label(), "图片");
        assert_eq!(WidgetKind::Shape.label(), "形状");
    }

    #[test]
    fn widget_kind_serializes_snake() {
        assert_eq!(
            serde_json::to_string(&WidgetKind::StackedBar).unwrap(),
            "\"stacked_bar\""
        );
        assert_eq!(
            serde_json::to_string(&WidgetKind::HorizontalBar).unwrap(),
            "\"horizontal_bar\""
        );
        assert_eq!(
            serde_json::to_string(&WidgetKind::Waterfall).unwrap(),
            "\"waterfall\""
        );
        assert_eq!(
            serde_json::to_string(&WidgetKind::Pivot).unwrap(),
            "\"pivot\""
        );
    }

    #[test]
    fn normalize_clamps_width() {
        let mut x = w("a", 0, 0, 20, 4);
        normalize(&mut x);
        assert_eq!(x.w, 12);
    }

    #[test]
    fn normalize_clamps_height() {
        let mut x = w("a", 0, 0, 4, 100);
        normalize(&mut x);
        assert_eq!(x.h, 40);
    }

    #[test]
    fn normalize_pulls_back_overflow_x() {
        let mut x = w("a", 10, 0, 6, 4);
        normalize(&mut x);
        assert_eq!(x.x, 6);
        assert_eq!(x.x + x.w, 12);
    }

    #[test]
    fn normalize_fills_empty_title() {
        let mut x = w("a", 0, 0, 4, 4);
        x.title = "  ".into();
        normalize(&mut x);
        assert_eq!(x.title, "柱状图");
    }

    #[test]
    fn normalize_zero_size() {
        let mut x = w("a", 0, 0, 0, 0);
        normalize(&mut x);
        assert_eq!(x.w, 1);
        assert_eq!(x.h, 1);
    }

    #[test]
    fn overlaps_detects() {
        assert!(overlaps(&w("a", 0, 0, 6, 4), &w("b", 3, 2, 6, 4)));
    }

    #[test]
    fn overlaps_false_when_apart() {
        assert!(!overlaps(&w("a", 0, 0, 6, 4), &w("b", 6, 0, 6, 4)));
        assert!(!overlaps(&w("a", 0, 0, 6, 4), &w("b", 0, 4, 6, 4)));
    }

    #[test]
    fn overlaps_self_is_false() {
        let a = w("a", 0, 0, 6, 4);
        assert!(!overlaps(&a, &a));
    }

    #[test]
    fn auto_arrange_no_overlap() {
        let mut ws = vec![
            w("a", 99, 99, 6, 4),
            w("b", 99, 99, 6, 4),
            w("c", 99, 99, 6, 4),
        ];
        auto_arrange(&mut ws);
        for i in 0..ws.len() {
            for j in (i + 1)..ws.len() {
                assert!(
                    !overlaps(&ws[i], &ws[j]),
                    "{} 和 {} 重叠",
                    ws[i].id,
                    ws[j].id
                );
            }
        }
    }

    #[test]
    fn auto_arrange_wraps_rows() {
        let mut ws = vec![w("a", 0, 0, 6, 4), w("b", 0, 0, 6, 4), w("c", 0, 0, 6, 4)];
        auto_arrange(&mut ws);
        assert_eq!(ws[0].x, 0);
        assert_eq!(ws[1].x, 6);
        assert_eq!(ws[2].x, 0);
        assert_eq!(ws[2].y, 4);
    }

    #[test]
    fn auto_arrange_full_width() {
        let mut ws = vec![w("a", 0, 0, 12, 3), w("b", 0, 0, 12, 3)];
        auto_arrange(&mut ws);
        assert_eq!(ws[1].y, 3);
    }

    #[test]
    fn auto_arrange_empty() {
        let mut ws: Vec<Widget> = vec![];
        auto_arrange(&mut ws);
        assert!(ws.is_empty());
    }

    #[test]
    fn dashboard_roundtrip() {
        let d = Dashboard {
            id: "d1".into(),
            name: "销售看板".into(),
            description: String::new(),
            widgets: vec![w("a", 0, 0, 6, 4)],
            refresh: RefreshMode::OnOpen,
            interval_secs: 60,
            theme: "dark".into(),
            pages: vec!["概览".into()],
            controls: Vec::new(),
            updated_at: 0,
        };
        let s = serde_json::to_string(&d).unwrap();
        let back: Dashboard = serde_json::from_str(&s).unwrap();
        assert_eq!(back.name, "销售看板");
        assert_eq!(back.widgets.len(), 1);
        assert_eq!(back.refresh, RefreshMode::OnOpen);
    }

    #[test]
    fn dashboard_controls_roundtrip() {
        let json = r#"{"id":"d","name":"n","updated_at":0,"controls":[{"name":"region","label":"区域","kind":"select","default":"华东","options":["华东","华南"]}]}"#;
        let d: Dashboard = serde_json::from_str(json).unwrap();
        assert_eq!(d.controls.len(), 1);
        assert_eq!(d.controls[0].name, "region");
        assert_eq!(d.controls[0].kind, "select");
        assert_eq!(d.controls[0].options.len(), 2);
        let back: Dashboard = serde_json::from_str(&serde_json::to_string(&d).unwrap()).unwrap();
        assert_eq!(back.controls[0].default, "华东");
    }

    #[test]
    fn dashboard_defaults() {
        let json = r#"{"id":"x","name":"n","updated_at":0}"#;
        let d: Dashboard = serde_json::from_str(json).unwrap();
        assert_eq!(d.interval_secs, 60);
        assert_eq!(d.refresh, RefreshMode::Manual);
        assert!(d.widgets.is_empty());
    }

    #[test]
    fn widget_defaults() {
        let json = r#"{"id":"w","title":"t","kind":"pie"}"#;
        let x: Widget = serde_json::from_str(json).unwrap();
        assert_eq!(x.w, 6);
        assert_eq!(x.h, 4);
        assert_eq!(x.x, 0);
    }

    #[test]
    fn palettes_all_have_six_colors() {
        for (name, colors) in palettes() {
            assert_eq!(colors.len(), 6, "{name} 应有 6 色");
            assert!(
                colors.iter().all(|c| c.starts_with('#')),
                "{name} 颜色格式错"
            );
        }
    }

    #[test]
    fn palettes_names_unique() {
        let ps = palettes();
        let mut names: Vec<_> = ps.iter().map(|(n, _)| *n).collect();
        names.sort();
        names.dedup();
        assert_eq!(names.len(), ps.len());
    }

    #[test]
    fn refresh_mode_serializes() {
        assert_eq!(
            serde_json::to_string(&RefreshMode::Interval).unwrap(),
            "\"interval\""
        );
    }
}
