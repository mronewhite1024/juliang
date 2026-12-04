// 巨量影视站源模块 · 1.0.0
// 数据接口：https://api.juliang.live/api/provide/vod/
// 列表、搜索、详情统一使用 ac=detail；ac=list 只用于取分类。
// 采集时固定 from=jlm3u8，只取智能线路组，避免把 jlplayer 播放页当成视频地址。
// vod_id 是 18 位大整数，必须经 host.preserveIntegers 转成字符串否则会丢精度。
// 智能线路约一成是 AES-128 加密 HLS，resolveMedia 会主动取 16 字节密钥，
// 以 base64 写入 media.hlsKey 后交给宿主；取密钥失败时仍返回播放地址，由宿主自行处理。

var CHANNEL = "巨量影视";
var API_BASE = "https://api.juliang.live";
var API_PATH = "/api/provide/vod/";
var SITE = "https://juliang.app";
var USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";
var RESPONSE_LIMIT = 12 * 1024 * 1024;
var REQUEST_TIMEOUT_MS = 20 * 1000;
var PLAYLIST_LIMIT = 2 * 1024 * 1024;
var CATEGORY_CACHE_MS = 10 * 60 * 1000;
var MAX_CHAPTERS = 1500;
var numericIdPattern = /^[1-9][0-9]{0,17}$/;
var categoryIdPattern = /^[1-9][0-9]{0,5}$/;

function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function text(value) {
  return value === null || value === undefined ? "" : String(value).trim();
}

function parseInteger(value) {
  var raw = text(value);
  return /^[+-]?\d+$/.test(raw) ? parseInt(raw, 10) : NaN;
}

function firstNonEmpty() {
  for (var i = 0; i < arguments.length; i++) {
    var value = text(arguments[i]);
    if (value !== "") return value;
  }
  return "";
}

function htmlUnescape(value) {
  var named = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
  return String(value === null || value === undefined ? "" : value).replace(
    /&(#[xX][0-9a-fA-F]+|#[0-9]+|[a-zA-Z]+);/g,
    function (entity, body) {
      if (body.charAt(0) === "#") {
        var hex = body.charAt(1) === "x" || body.charAt(1) === "X";
        var code = hex ? parseInt(body.slice(2), 16) : parseInt(body.slice(1), 10);
        return code > 0 && code <= 0x10ffff ? String.fromCodePoint(code) : entity;
      }
      return Object.prototype.hasOwnProperty.call(named, body) ? named[body] : entity;
    },
  );
}

function stripTags(value) {
  return htmlUnescape(String(value === null || value === undefined ? "" : value).replace(/<[^>]*>/g, " "))
    .replace(/\s+/g, " ")
    .trim();
}

function truncate(value, limit) {
  var raw = text(value);
  return raw.length <= limit ? raw : raw.slice(0, limit) + "...";
}

function resolveAddress(raw) {
  var value = htmlUnescape(text(raw)).replace(/\\\//g, "/");
  if (value === "") return "";
  if (/^https?%3a/i.test(value)) {
    try {
      value = decodeURIComponent(value);
    } catch (error) {}
  }
  value = value.replace(/^http:\/\//i, "https://");
  if (/^https?:\/\//i.test(value)) return value;
  if (value.indexOf("//") === 0) return "https:" + value;
  try {
    return host.resolveUrl(SITE + "/", value);
  } catch (error) {
    return "";
  }
}

function mediaAddress(raw) {
  var value = resolveAddress(raw);
  if (!/^https?:\/\//i.test(value)) return "";
  return /\.(?:m3u8|mp4|flv|mkv|ts|avi)(?:[?#]|$)/i.test(value) || /m3u8/i.test(value) ? value : "";
}

function encodeQuery(params) {
  var parts = [];
  var keys = Object.keys(params);
  for (var i = 0; i < keys.length; i++) {
    var value = params[keys[i]];
    if (value === null || value === undefined || String(value) === "") continue;
    parts.push(encodeURIComponent(keys[i]) + "=" + encodeURIComponent(String(value)));
  }
  return parts.join("&");
}

function apiRequest(params) {
  var address = API_BASE + API_PATH + "?" + encodeQuery(params);
  var response = host.fetch({
    method: "GET",
    url: address,
    headers: {
      "User-Agent": USER_AGENT,
      Accept: "application/json, text/plain, */*",
      Referer: SITE + "/",
    },
    limit: RESPONSE_LIMIT,
    timeoutMs: REQUEST_TIMEOUT_MS,
    followRedirects: true,
    anyStatus: true,
  });
  if (response.status !== 200) throw new Error(CHANNEL + "接口 HTTP " + response.status);
  if (response.oversized) throw new Error(CHANNEL + "接口响应超出大小限制");
  var raw = text(response.body).replace(/^\uFEFF/, "");
  var data;
  try {
    data = JSON.parse(host.preserveIntegers(raw));
  } catch (error) {
    throw new Error(CHANNEL + "接口返回的不是 JSON");
  }
  if (!isRecord(data) || (!Array.isArray(data.list) && !Array.isArray(data.class))) {
    throw new Error(CHANNEL + "接口未返回采集数据");
  }
  return data;
}

function apiRows(data) {
  return isRecord(data) && Array.isArray(data.list) ? data.list : [];
}

function apiPageCount(data) {
  if (!isRecord(data)) return 0;
  var count = parseInteger(data.pagecount);
  return count > 0 ? count : 0;
}

function splitTags(value) {
  var tags = [];
  var parts = String(value === null || value === undefined ? "" : value).split(/[,，、/|]/);
  for (var i = 0; i < parts.length; i++) {
    var tag = stripTags(parts[i]);
    if (tag !== "" && tag.length <= 12 && tags.indexOf(tag) < 0) tags.push(tag);
  }
  return tags;
}

function releaseStatus(remark) {
  if (/完结|全集/.test(remark)) return "finished";
  if (/更新|连载|第\s*\d+\s*[集话期]/.test(remark)) return "ongoing";
  return "unknown";
}

function dramaFromRow(row) {
  if (!isRecord(row)) return null;
  var sourceId = text(row.vod_id);
  var title = stripTags(text(row.vod_name));
  if (!numericIdPattern.test(sourceId) || title === "") return null;
  var desc = stripTags(text(row.vod_content));
  var remark = stripTags(text(row.vod_remarks));
  var tags = splitTags(text(row.vod_class));
  var category = stripTags(text(row.type_name));
  var cover = resolveAddress(text(row.vod_pic));
  var drama = {
    id: host.dramaId(sourceId),
    source: host.source,
    sourceId: sourceId,
    title: truncate(title, 512),
    name: truncate(title, 512),
    desc: truncate(desc, 2000),
    intro: truncate(desc, 2000),
    remark: truncate(remark, 200),
    categoryName: firstNonEmpty(category, tags.length > 0 ? tags[0] : CHANNEL),
    channelName: CHANNEL,
    tags: tags,
    releaseStatus: releaseStatus(remark),
    totalEpisode: 0,
    episodeCount: 0,
  };
  if (cover !== "" && /^https?:\/\//i.test(cover)) {
    drama.cover = cover;
    drama.coverUrl = cover;
  }
  var score = text(row.vod_score);
  if (score !== "" && score !== "0" && score !== "0.0") drama.score = score;
  var views = text(row.vod_hits);
  if (views !== "") drama.views = views;
  var date = firstNonEmpty(text(row.vod_pubdate), text(row.vod_time));
  if (date !== "") drama.onlineDate = date;
  var area = stripTags(text(row.vod_area));
  if (area !== "") drama.area = area;
  var year = stripTags(text(row.vod_year));
  if (year !== "") drama.year = year;
  var actor = stripTags(text(row.vod_actor));
  if (actor !== "") drama.actor = actor;
  var director = stripTags(text(row.vod_director));
  if (director !== "") drama.director = director;
  var total = /(?:全|共|更新至?第?)\s*(\d+)\s*[集话期]/.exec(remark);
  if (total) {
    drama.totalEpisode = parseInteger(total[1]);
    drama.episodeCount = parseInteger(total[1]);
  } else {
    var serial = parseInteger(row.vod_serial);
    if (serial > 0) {
      drama.totalEpisode = serial;
      drama.episodeCount = serial;
    }
  }
  return drama;
}

function dramasFromRows(rows) {
  var items = [];
  var seen = {};
  for (var i = 0; i < rows.length; i++) {
    var drama = dramaFromRow(rows[i]);
    if (drama !== null && !seen[drama.id]) {
      seen[drama.id] = true;
      items.push(drama);
    }
  }
  return items;
}

function chapterOf(sourceId, episode, title, address) {
  return {
    id: host.chapterId(sourceId, String(episode)),
    source: host.source,
    title: title,
    currentEpisode: episode,
    videoUrl: address,
    pageUrl: address,
    referer: SITE + "/",
  };
}

function chaptersFromRow(row) {
  if (!isRecord(row)) return [];
  var sourceId = text(row.vod_id);
  var playURL = text(row.vod_play_url);
  if (!numericIdPattern.test(sourceId) || playURL === "") return [];
  var best = [];
  var bestHls = -1;
  var groups = playURL.split("$$$");
  for (var g = 0; g < groups.length; g++) {
    var chapters = [];
    var hls = 0;
    var lines = groups[g].split("#");
    for (var i = 0; i < lines.length; i++) {
      var trimmed = text(lines[i]);
      if (trimmed === "") continue;
      var name = trimmed;
      var rawAddress = "";
      var separator = trimmed.indexOf("$");
      if (separator >= 0) {
        name = trimmed.slice(0, separator);
        rawAddress = trimmed.slice(separator + 1);
      } else if (/^(?:https?:)?\/\//i.test(trimmed)) {
        name = "";
        rawAddress = trimmed;
      }
      var address = mediaAddress(rawAddress);
      if (address === "") continue;
      if (/\.m3u8(?:[?#]|$)/i.test(address)) hls++;
      var episode = chapters.length + 1;
      chapters.push(
        chapterOf(
          sourceId,
          episode,
          truncate(firstNonEmpty(stripTags(name), "第" + episode + "集"), 200),
          address,
        ),
      );
      if (chapters.length >= MAX_CHAPTERS) break;
    }
    if (chapters.length === 0) continue;
    if (hls > bestHls || (hls === bestHls && chapters.length > best.length)) {
      best = chapters;
      bestHls = hls;
    }
  }
  return best;
}

function apiCategories() {
  var data = apiRequest({ ac: "list", pagesize: "1" });
  var rows = isRecord(data) && Array.isArray(data.class) ? data.class : [];
  var items = [];
  var seen = {};
  for (var i = 0; i < rows.length; i++) {
    var row = rows[i];
    if (!isRecord(row)) continue;
    var id = text(row.type_id);
    var name = stripTags(text(row.type_name));
    if (!categoryIdPattern.test(id) || name === "" || name.length > 20 || seen[id]) continue;
    seen[id] = true;
    items.push({ id: id, name: name });
  }
  return items;
}

function cacheRead(key) {
  try {
    var value = host.cacheGet(key);
    return value === null || value === undefined ? "" : text(value);
  } catch (error) {
    return "";
  }
}

function cacheWrite(key, value, ttlMs) {
  try {
    host.cacheSet(key, value, ttlMs);
  } catch (error) {}
}

function categories(force) {
  if (!force) {
    try {
      var cached = JSON.parse(cacheRead("categories") || "null");
      if (Array.isArray(cached) && cached.length > 0) return cached;
    } catch (error) {}
  }
  var items = apiCategories();
  if (items.length === 0) throw new Error(CHANNEL + "暂未返回可用分类");
  cacheWrite("categories", JSON.stringify(items), CATEGORY_CACHE_MS);
  return items;
}

function validCategory(category) {
  var value = text(category);
  return value === "" || categoryIdPattern.test(value);
}

function catalogPage(page, category) {
  page = Math.max(1, Math.floor(Number(page) || 1));
  var value = text(category);
  if (!validCategory(value)) throw new Error(CHANNEL + "分类无效");
  var params = { ac: "detail", from: "jlm3u8", pg: String(page), pagesize: "20" };
  if (value !== "") params.t = value;
  var data = apiRequest(params);
  var items = dramasFromRows(apiRows(data));
  var pages = apiPageCount(data);
  return { items: items, hasMore: pages > page, page: page, totalPage: pages };
}

function search(page, query) {
  page = Math.max(1, Math.floor(Number(page) || 1));
  var keyword = text(query);
  if (keyword === "") return { items: [], hasMore: false, page: page, totalPage: 0 };
  if (keyword.length > 80) throw new Error("请输入 1 至 80 个字符的搜索词");
  var data = apiRequest({
    ac: "detail",
    from: "jlm3u8",
    wd: keyword,
    pg: String(page),
    pagesize: "20",
  });
  var items = dramasFromRows(apiRows(data));
  var pages = apiPageCount(data);
  return { items: items, hasMore: pages > page, page: page, totalPage: pages };
}

function detail(sourceId) {
  var id = text(sourceId);
  if (!numericIdPattern.test(id)) throw new Error(CHANNEL + "影片 ID 无效");
  var rows = apiRows(apiRequest({ ac: "detail", from: "jlm3u8", ids: id }));
  var row = null;
  for (var i = 0; i < rows.length; i++) {
    if (isRecord(rows[i]) && text(rows[i].vod_id) === id) {
      row = rows[i];
      break;
    }
  }
  if (row === null) throw new Error(CHANNEL + "未返回该影片，可能已下线");
  var drama = dramaFromRow(row);
  if (drama === null) throw new Error(CHANNEL + "影片数据无效");
  var chapters = chaptersFromRow(row);
  if (chapters.length === 0) throw new Error(CHANNEL + "没有返回可播放的分集");
  drama.totalEpisode = chapters.length;
  drama.episodeCount = chapters.length;
  return { drama: drama, chapters: chapters };
}

function fetchPlaylistText(address, referer) {
  try {
    return text(
      host.fetchText({
        url: address,
        referer: referer,
        userAgent: USER_AGENT,
        noCache: true,
      }).body,
    );
  } catch (error) {
    return "";
  }
}

function pickVariant(body, address) {
  var lines = body.split(/\r?\n/);
  var bestBandwidth = -1;
  var bestLine = "";
  for (var i = 0; i < lines.length; i++) {
    var line = text(lines[i]);
    if (line.toUpperCase().indexOf("#EXT-X-STREAM-INF:") !== 0) continue;
    var bandwidthMatch = line.match(/BANDWIDTH=(\d+)/i);
    var bandwidth = bandwidthMatch ? parseInt(bandwidthMatch[1], 10) : 0;
    for (var j = i + 1; j < lines.length && j <= i + 3; j++) {
      var candidate = text(lines[j]);
      if (candidate === "" || candidate.charAt(0) === "#") continue;
      if (bandwidth >= bestBandwidth) {
        bestBandwidth = bandwidth;
        bestLine = candidate;
      }
      break;
    }
  }
  if (bestLine === "") return address;
  var sub = bestLine.replace(/\\\//g, "/");
  if (!/^https?:\/\//i.test(sub)) {
    try {
      sub = host.resolveUrl(address, sub);
    } catch (error) {
      return address;
    }
  }
  return /^https?:\/\//i.test(sub) ? sub : address;
}

function readPlaylist(address, referer) {
  var body = fetchPlaylistText(address, referer);
  if (body === "" || body.indexOf("#EXT-X-STREAM-INF") < 0) {
    return { url: address, body: body };
  }
  var sub = pickVariant(body, address);
  if (sub === address) return { url: address, body: body };
  var subBody = fetchPlaylistText(sub, referer);
  return { url: sub, body: subBody };
}

function readHlsKey(body, playlistUrl, referer) {
  if (body === "") return "";
  var match = /#EXT-X-(?:KEY|SESSION-KEY):[^\r\n]*URI\s*=\s*"([^"]+)"/i.exec(body);
  if (!match) return "";
  var uri = text(match[1]).replace(/\\\//g, "/");
  if (uri === "") return "";
  if (!/^https?:\/\//i.test(uri)) {
    try {
      uri = host.resolveUrl(playlistUrl, uri);
    } catch (error) {
      return "";
    }
  }
  if (!/^https?:\/\//i.test(uri)) return "";
  try {
    var response = host.fetch({
      method: "GET",
      url: uri,
      headers: { "User-Agent": USER_AGENT, Referer: referer },
      binary: true,
      limit: 64 * 1024,
      timeoutMs: 10 * 1000,
      followRedirects: true,
      anyStatus: true,
    });
    if (response.status !== 200) return "";
    var encoded = host.base64Encode(response.body);
    if (host.hexEncode(host.base64Decode(encoded)).length !== 32) return "";
    return encoded;
  } catch (error) {
    return "";
  }
}

function resolveMedia(task) {
  var chapter = task && task.chapter ? task.chapter : {};
  var address = mediaAddress(firstNonEmpty(chapter.videoUrl, chapter.pageUrl));
  if (address === "") {
    var dramaId = text(task && task.dramaId);
    var prefix = host.source + ":";
    var id = dramaId.indexOf(prefix) === 0 ? dramaId.slice(prefix.length) : dramaId;
    if (numericIdPattern.test(id)) {
      var rows = apiRows(apiRequest({ ac: "detail", from: "jlm3u8", ids: id }));
      for (var i = 0; i < rows.length && address === ""; i++) {
        var chapters = chaptersFromRow(rows[i]);
        if (chapters.length > 0) address = chapters[0].videoUrl;
      }
    }
  }
  if (address === "") throw new Error(CHANNEL + "章节缺少播放地址");
  var referer = SITE + "/";
  var playlist = readPlaylist(address, referer);
  var media = { url: playlist.url, referer: referer };
  if (
    playlist.body !== "" &&
    (playlist.body.indexOf("#EXT-X-KEY") >= 0 || playlist.body.indexOf("#EXT-X-SESSION-KEY") >= 0)
  ) {
    var key = readHlsKey(playlist.body, playlist.url, referer);
    if (key !== "") media.hlsKey = key;
  }
  try {
    return host.finishMedia(media);
  } catch (error) {
    return media;
  }
}

module.exports = {
  validCategory: validCategory,
  categories: categories,
  catalogPage: catalogPage,
  search: search,
  detail: detail,
  resolveMedia: resolveMedia,
};
