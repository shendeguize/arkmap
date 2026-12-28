// 小程序运行配置。
// dataBaseUrl 留空时使用内置兜底数据；配置为云存储/CDN 静态数据根地址后，
// 小程序会按 manifest 版本增量下载城市数据包。
// 已配置 cloudEnv 且 wx.cloud.callFunction 可用时，优先通过 dataCloudFunction
// 指定的云函数读取公开地图数据；云端失败时回退 HTTPS 地址、缓存与内置数据。
module.exports = {
  dataBaseUrl: 'https://shendeguize.github.io/arkmap/map-data',
  cloudEnv: 'arkmap-prod-d8gp8ihyk098de5e6',
  dataCloudFunction: 'getMapData',
  repoUrl: 'https://github.com/shendeguize/arkmap',
  siteUrl: 'https://shendeguize.github.io/arkmap',
  defaultCity: 'shanghai',
};
