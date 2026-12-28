const cloud = require('wx-server-sdk');
const { createHandler } = require('./cleanup.js');

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV });
const db = cloud.database();
const handler = createHandler({ cloud, db, logger: console });

exports.main = handler.main;
