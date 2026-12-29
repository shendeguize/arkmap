// 浏览列表卡片的中性记录数文案：不推断来源类型，只展示记录条数。
function recordCountText(count) {
  return count > 0 ? `${count} 条记录` : '暂无记录';
}

module.exports = { recordCountText };
