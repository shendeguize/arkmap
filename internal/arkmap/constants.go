package arkmap

import (
	"os"
	"path/filepath"
)

// FindRoot locates the repository root from ARKMAP_ROOT or the current directory.
func FindRoot() string {
	if env := os.Getenv("ARKMAP_ROOT"); env != "" {
		return env
	}
	cwd, err := os.Getwd()
	if err != nil {
		return "."
	}
	dir := cwd
	for {
		if fileExists(filepath.Join(dir, "data", "stores")) && fileExists(filepath.Join(dir, "schemas")) {
			return dir
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			break
		}
		dir = parent
	}
	return cwd
}

func fileExists(path string) bool {
	_, err := os.Stat(path)
	return err == nil
}

var CityNames = map[string]string{"shanghai": "上海"}

var CityPrefixes = map[string]string{"shanghai": "sh"}

type Bounds struct {
	MinLat, MaxLat, MinLng, MaxLng float64
}

var CityBounds = map[string]Bounds{
	"shanghai": {MinLat: 30.6, MaxLat: 31.9, MinLng: 120.8, MaxLng: 122.2},
}

type Center struct {
	Lat, Lng float64
}

var CityCenters = map[string]Center{
	"shanghai": {Lat: 31.2304, Lng: 121.4737},
}

var ProductTypeLabels = map[string]string{
	"pass":           "通行证/通行认证",
	"official_goods": "官方周边",
	"blind_box":      "盲抽/盲盒",
	"second_hand":    "中古",
	"other":          "其他",
}

var ArknightsLevelLabels = map[string]string{
	"main":     "主营方舟谷",
	"many":     "方舟谷较多",
	"some":     "有方舟谷",
	"formerly": "曾经有售",
	"none":     "目前无方舟谷",
	"unknown":  "方舟相关度待核实",
}

var VerificationLabels = map[string]string{
	"community-reported": "社区反馈（单来源）",
	"corroborated":       "社区反馈（多来源）",
	"reviewed":           "已核实",
	"published":          "已发布",
	"dormant":            "历史信息（长期无更新）",
	"disputed":           "存在争议",
}

var StoreStatusLabels = map[string]string{
	"open":    "营业中",
	"closed":  "已闭店",
	"moved":   "已搬迁",
	"unknown": "状态待确认",
}

var SourceTypeLabels = map[string]string{
	"news_article":     "新闻/媒体报道",
	"web_note":         "公开笔记/攻略",
	"official_account": "官方账号/商品页",
	"official_site":    "官方网站",
	"map":              "地图/地点页",
	"player_report":    "玩家实拍/投稿",
	"maintainer":       "维护者整理",
	"other":            "其他公开来源",
}

var BoxStatusLabels = map[string]string{
	"on_sale":      "在售/已上架",
	"preorder":     "预售",
	"reprint":      "再贩",
	"announced":    "已公布",
	"discontinued": "已下架/停售",
	"unknown":      "状态待确认",
}

var VisibleVerifications = map[string]bool{
	"corroborated": true,
	"reviewed":     true,
	"published":    true,
	"dormant":      true,
}

const (
	StaleStoreDays             = 90
	ObservationRecentDays      = 1
	ObservationRecentIntelDays = 7
	ObservationConfirmDays     = 30
)

type LabelDef struct {
	Name        string
	Color       string
	Description string
}

var LabelDefs = []LabelDef{
	{"status/community-reported", "ededed", "社区已提交，等待补充或确认"},
	{"status/ready", "0e8a16", "自动检查通过，可顺手确认"},
	{"status/corroborated", "1d76db", "有独立信息相互印证"},
	{"status/reviewed", "5319e7", "有协作者自愿核实（添加后自动入库）"},
	{"status/published", "006b75", "已入库发布"},
	{"status/dormant", "fbca04", "长期无新信息，自动降级"},
	{"status/disputed", "b60205", "信息存在争议，暂停争议字段展示"},
	{"type/new-store", "c2e0c6", "新增门店"},
	{"type/update", "bfd4f2", "门店信息修正"},
	{"type/observation", "d4c5f9", "商品/盒号目击记录"},
	{"type/closure", "f9d0c4", "闭店反馈"},
	{"type/move", "fef2c0", "搬迁反馈"},
	{"type/catalog", "e6e6fa", "盒号目录修正"},
	{"city/shanghai", "0052cc", "上海"},
	{"city/other", "cccccc", "其他城市"},
	{"risk/duplicate", "d93f0b", "疑似重复门店"},
	{"risk/source-missing", "d93f0b", "缺少公开来源"},
	{"risk/geo-mismatch", "d93f0b", "地址与坐标可能不一致"},
	{"risk/conflict", "d93f0b", "与已有资料冲突"},
	{"risk/high-impact", "d93f0b", "闭店/搬迁等影响较大的修改"},
	{"risk/spam", "d93f0b", "疑似垃圾/隐私/无效信息"},
	{"help/need-source", "fef2c0", "缺一条公开来源"},
	{"help/need-location", "fef2c0", "缺地址或坐标"},
	{"help/need-confirmation", "fef2c0", "需要有人顺手确认"},
	{"help/duplicate-check", "fef2c0", "需要判断是否重复"},
	{"help/freshness-check", "fef2c0", "信息可能过期，需要更新"},
	{"effort/one-minute", "c5def5", "一分钟可完成"},
	{"effort/local-knowledge", "c5def5", "需要本地/到店知识"},
	{"effort/discussion", "c5def5", "需要讨论"},
	{"source/miniprogram", "e99695", "来自微信小程序投稿"},
	{"source/github", "e99695", "来自 GitHub Issue Form"},
	{"source/maintainer", "e99695", "维护者整理/导入"},
}

const (
	DefaultRepoURL = "https://github.com/shendeguize/arkmap"
	DefaultRepo    = "shendeguize/arkmap"
)
