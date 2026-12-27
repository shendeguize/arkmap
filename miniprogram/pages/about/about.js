const config = require('../../config.js');

Page({
  data: {
    issuesUrl: config.repoUrl + '/issues',
    privacyUrl: config.siteUrl + '/privacy.html',
    termsUrl: config.siteUrl + '/terms.html',
    licenseUrl: config.repoUrl + '/blob/main/docs/license-data.md',
    showMore: false,
  },

  toggleMore() {
    this.setData({ showMore: !this.data.showMore });
  },

  copyLink(e) {
    const url = e.currentTarget.dataset.url;
    if (url) wx.setClipboardData({ data: url });
  },
});
