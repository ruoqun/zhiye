/* ===================== 配置 ===================== */
const CONFIG_NAME = '阅读器配置.json';
const DATA_DIR = 'zhiye';      // 配置写进所选书库下的 zhiye/，换电脑把文件夹整个拷走就行
const BACKUP_DIR = '备份';      // 上一版配置轮换在这里，FSA 没有原子替换
const LS_KEY = 'zhijian.config.v1';
/* 配置 JSON 的真实字节数。只在设置页打开时算一次：Blob 会拷一份，几百 KB 约几毫秒 */
function cfgBytes() { try { return new Blob([JSON.stringify(S.cfg)]).size; } catch (e) { return 0; } }
const IDENTITY_DEFAULTS = { seal: '纸', name: '纸页', sub: '本地 EPUB 阅读器', title: '' };
/* 页面上可以整块关掉的四样东西，默认全开；勾掉即隐藏，不影响功能 */
const IDENT_SHOW = { seal: '印章字', text: '名称与副标题', stats: '头部统计', foot: '底部声明' };

