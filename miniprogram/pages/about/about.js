const config = require('../../config.js');
const data = require('../../utils/data.js');

Page({
  data: {
    version: '',
    repoUrl: config.repoUrl,
    issueUrl: config.repoUrl + '/issues/new/choose',
    privacyUrl: config.siteUrl + '/privacy.html',
    termsUrl: config.siteUrl + '/terms.html',
    licenseUrl: config.repoUrl + '/blob/main/docs/license-data.md',
    runbookUrl: config.repoUrl + '/blob/main/docs/runbook.md',
  },

  async onLoad() {
    try {
      const result = await data.getManifest();
      this.setData({ version: result.manifest.version });
    } catch (err) {
      // ignore
    }
  },

  copyLink(e) {
    const url = e.currentTarget.dataset.url;
    if (url) wx.setClipboardData({ data: url });
  },
});
