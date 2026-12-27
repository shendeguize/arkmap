/**
 * getMapData 云函数入口。
 * 无第三方依赖，只读提供已发布的 ArkMap 公开数据；不记录、不返回任何用户数据。
 */
const { createHandler } = require('./lib.js');

const handler = createHandler();

exports.main = handler.main;
