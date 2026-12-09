define(function(require, exports) {
	var HLS_MIME = 'application/vnd.apple.mpegurl';
	var DANMAKU_STORAGE_PREFIX = 'kodArtPlayerDanmaku:';
	var DANMAKU_MAX = 1000;
	var SUBTITLE_TYPES = ['vtt', 'srt', 'ass', 'ssa'];

	var tips = function(message) {
		try {
			if (window.Tips && Tips.tips) return Tips.tips(message, false);
			if (window.parent && window.parent.Tips && window.parent.Tips.tips) {
				return window.parent.Tips.tips(message, false);
			}
		} catch (e) {}
		try { console.warn('[ArtPlayer] ' + message); } catch (e) {}
	};

	var pageLang = function() {
		var lang = String((navigator.language || navigator.userLanguage || 'en')).toLowerCase();
		return lang.indexOf('zh') === 0 ? 'zh-cn' : 'en';
	};

	var pathExt = function(path) {
		var value = String(path || '');
		var slash = value.lastIndexOf('/');
		var dot = value.lastIndexOf('.');
		return dot > slash ? value.substring(dot + 1).toLowerCase() : '';
	};

	var pathBase = function(path) {
		var value = String(path || '');
		var ext = pathExt(value);
		return ext ? value.substring(0, value.length - ext.length - 1) : value;
	};

	var pathName = function(path) {
		var value = String(path || '');
		return value.substring(value.lastIndexOf('/') + 1);
	};

	// 生成字幕候选路径：优先"同名不同扩展名"（movie.vtt），
	// 兼容"视频文件名后直接加扩展名"（movie.mp4.vtt）。
	var subtitleCandidates = function(path) {
		var base = pathBase(path);
		var list = [];
		for (var i = 0; i < SUBTITLE_TYPES.length; i++) {
			var ext = SUBTITLE_TYPES[i];
			list.push(base + '.' + ext);
			list.push(String(path || '') + '.' + ext);
		}
		return list;
	};

	var decodeSubtitleText = function(buffer) {
		if (!buffer) return '';
		var bytes = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
		var decode = function(encoding) {
			try { return new TextDecoder(encoding).decode(bytes); } catch (e) { return ''; }
		};
		var text = decode('utf-8');
		if (text && text.indexOf('\uFFFD') < 0) return text.replace(/^\uFEFF/, '');
		// 兼容 GBK/GB2312 编码的中文字幕
		var gbk = decode('gbk');
		if (gbk && gbk.indexOf('\uFFFD') < 0) return gbk.replace(/^\uFEFF/, '');
		return text.replace(/^\uFEFF/, '');
	};

	var isSubtitleText = function(text, type) {
		var value = String(text || '').replace(/^\uFEFF/, '').trim();
		if (!value) return false;
		if (type === 'vtt') return /^WEBVTT/i.test(value);
		if (type === 'srt') return /\d{1,2}:\d{2}:\d{2}[,.]\d{1,3}\s*-->/i.test(value);
		if (type === 'ass' || type === 'ssa') return /\[Script Info\]/i.test(value) || /\[Events\]/i.test(value);
		return true;
	};

	var pathDir = function(path) {
		var value = String(path || '').replace(/\\/g, '/');
		var index = value.lastIndexOf('/');
		if (index < 0) return '';
		return index === 0 ? '/' : value.substring(0, index);
	};

	// 列出视频所在目录里所有可能属于它的字幕文件。
	// 支持 movie.vtt、movie.chs.vtt、movie.zh-CN.srt、movie.mp4.ass 等命名。
	var listSubtitlePaths = function(path) {
		if (!window.Promise || !window.$) return Promise.resolve([]);
		var appHost = (typeof G !== 'undefined' && G.appHost) ? G.appHost : '';
		if (!appHost) return Promise.resolve([]);
		var decodedPath = decodePath(path);
		var dir = pathDir(decodedPath);
		var base = pathName(pathBase(decodedPath)).toLowerCase();
		var fullName = pathName(decodedPath).toLowerCase();
		var url;
		if (typeof G !== 'undefined' && G.user) {
			url = appHost + 'share/pathList&user=' + encodeURIComponent(G.user) +
				'&sid=' + encodeURIComponent(G.sid || '') +
				'&path=' + encodeURIComponent(dir);
		} else {
			url = appHost + 'explorer/pathList&path=' + encodeURIComponent(dir);
		}
		return new Promise(function(resolve) {
			$.ajax({
				url: url,
				dataType: 'json',
				cache: false,
				success: function(res) {
					var files = res && res.code && res.data && res.data.fileList ? res.data.fileList : [];
					var matched = [];
					for (var i = 0; i < files.length; i++) {
						var file = files[i] || {};
						var name = String(file.name || pathName(file.path || '')).toLowerCase();
						var ext = pathExt(name);
						if (SUBTITLE_TYPES.indexOf(ext) < 0) continue;
						var score = -1;
						if (name === base + '.' + ext) score = 0;
						else if (name === fullName + '.' + ext) score = 1;
						else if (name.indexOf(base + '.') === 0) score = 2;
						else if (name.indexOf(fullName + '.') === 0) score = 3;
						if (score < 0) continue;
						var filePath = String(file.path || '');
						if (!filePath) {
							filePath = dir.replace(/\/$/, '') + '/' + (file.name || name);
						} else if (filePath.charAt(0) !== '/' && dir) {
							filePath = dir.replace(/\/$/, '') + '/' + filePath;
						}
						matched.push({ score: score, path: filePath });
					}
					matched.sort(function(a, b) { return a.score - b.score; });
					var list = [];
					for (var j = 0; j < matched.length; j++) list.push(matched[j].path);
					resolve(list);
				},
				error: function() {
					resolve([]);
				}
			});
		});
	};

	// 依次尝试候选字幕，返回第一个真实存在且内容合法的字幕。
	var resolveSubtitle = function(path) {
		if (!window.fetch || !window.Promise || !window.core || !core.path2url) return null;
		var fallback = subtitleCandidates(path);
		return listSubtitlePaths(path).catch(function() {
			return [];
		}).then(function(listed) {
			var candidates = [];
			var seen = {};
			var push = function(value) {
				value = String(value || '');
				if (!value || seen[value]) return;
				seen[value] = true;
				candidates.push(value);
			};
			for (var i = 0; i < listed.length; i++) push(listed[i]);
			for (var j = 0; j < fallback.length; j++) push(fallback[j]);

			var index = 0;
			var next = function() {
				if (index >= candidates.length) return Promise.resolve(null);
				var candidate = candidates[index++];
				var type = pathExt(candidate);
				var url = '';
				try { url = core.path2url(candidate); } catch (e) { return next(); }
				if (!url) return next();
				return fetch(url, {
					credentials: 'same-origin',
					cache: 'no-cache'
				}).then(function(response) {
					if (!response.ok) throw new Error('HTTP ' + response.status);
					return response.arrayBuffer();
				}).then(function(buffer) {
					var text = decodeSubtitleText(buffer);
					if (!isSubtitleText(text, type)) throw new Error('not a subtitle');
					return { text: text, type: type, name: pathName(candidate) };
				}).catch(function() {
					return next();
				});
			};
			return next();
		});
	};

	var joinPath = function(basePath, relative) {
		relative = String(relative || '').replace(/\\/g, '/');
		basePath = String(basePath || '').replace(/\\/g, '/');
		var index = basePath.lastIndexOf('/');
		var baseDir = index >= 0 ? basePath.substring(0, index + 1) : '';
		var combined = baseDir + relative;
		var leading = combined.charAt(0) === '/' ? '/' : '';
		var parts = combined.split('/');
		var output = [];
		for (var i = 0; i < parts.length; i++) {
			var part = parts[i];
			if (!part || part === '.') continue;
			if (part === '..') {
				if (output.length) output.pop();
				continue;
			}
			output.push(part);
		}
		return leading + output.join('/');
	};

	var splitUriSuffix = function(uri) {
		var hash = '';
		var query = '';
		var hashIndex = uri.indexOf('#');
		if (hashIndex >= 0) {
			hash = uri.substring(hashIndex);
			uri = uri.substring(0, hashIndex);
		}
		var queryIndex = uri.indexOf('?');
		if (queryIndex >= 0) {
			query = uri.substring(queryIndex);
			uri = uri.substring(0, queryIndex);
		}
		return { value: uri, query: query, hash: hash };
	};

	var decodePath = function(value) {
		try { return decodeURIComponent(value); } catch (e) { return value; }
	};

	var appendSuffix = function(url, parts) {
		if (parts.query) {
			url += (url.indexOf('?') >= 0 ? '&' : '?') + parts.query.substring(1);
		}
		return url + parts.hash;
	};

	var resolveUri = function(basePath, uri) {
		uri = String(uri || '').trim();
		if (!uri) return uri;
		if (/^(https?:)?\/\//i.test(uri) || /^(data|blob):/i.test(uri)) return uri;
		if (uri.charAt(0) === '/') return uri;

		var parts = splitUriSuffix(uri);
		return appendSuffix(core.path2url(joinPath(basePath, decodePath(parts.value))), parts);
	};

	var rewritePlaylist = function(text, basePath) {
		var lines = String(text || '').split(/\r?\n/);
		for (var i = 0; i < lines.length; i++) {
			var line = lines[i];
			var trimmed = line.trim();
			if (!trimmed) continue;
			if (trimmed.charAt(0) === '#') {
				lines[i] = line.replace(/URI="([^"]*)"/g, function(match, uri) {
					return 'URI="' + resolveUri(basePath, uri) + '"';
				});
			} else {
				lines[i] = resolveUri(basePath, trimmed);
			}
		}
		return lines.join('\n');
	};

	var pickVariant = function(text) {
		var lines = String(text || '').split(/\r?\n/);
		var best = null;
		var bestBandwidth = -1;
		for (var i = 0; i < lines.length; i++) {
			if (!/^#EXT-X-STREAM-INF:/i.test(lines[i])) continue;
			var bandwidth = 0;
			var match = /BANDWIDTH=(\d+)/i.exec(lines[i]);
			if (match) bandwidth = parseInt(match[1], 10) || 0;
			var j = i + 1;
			while (j < lines.length && (!lines[j].trim() || lines[j].trim().charAt(0) === '#')) j++;
			if (j < lines.length && bandwidth >= bestBandwidth) {
				best = lines[j].trim();
				bestBandwidth = bandwidth;
			}
		}
		return best;
	};

	var fetchPlaylist = function(url, path, depth) {
		depth = depth || 0;
		if (!window.fetch || !window.Promise) {
			return Promise.reject(new Error('fetch is not supported'));
		}
		return fetch(url, {
			credentials: 'same-origin',
			cache: 'no-cache'
		}).then(function(response) {
			if (!response.ok) throw new Error('HTTP ' + response.status);
			return response.text();
		}).then(function(text) {
			text = String(text || '').replace(/^\uFEFF/, '');
			if (depth < 3 && /#EXT-X-STREAM-INF/i.test(text)) {
				var variant = pickVariant(text);
				if (variant) {
					var variantParts = splitUriSuffix(variant);
					var variantPath = joinPath(path, decodePath(variantParts.value));
					return fetchPlaylist(appendSuffix(core.path2url(variantPath), variantParts), variantPath, depth + 1);
				}
			}
			var rewritten = rewritePlaylist(text, path);
			return URL.createObjectURL(new Blob([rewritten], {
				type: 'application/vnd.apple.mpegurl'
			}));
		});
	};

	var createHls = function(video, url, path, art) {
		var destroyed = false;
		var objectUrl = null;
		var hls = null;

		var cleanup = function() {
			destroyed = true;
			if (objectUrl) {
				try { URL.revokeObjectURL(objectUrl); } catch (e) {}
				objectUrl = null;
			}
			if (hls) {
				try { hls.destroy(); } catch (e) {}
				hls = null;
			}
		};

		art.on('destroy', cleanup);

		var useNative = function() {
			if (!video.canPlayType(HLS_MIME)) {
				art.notice.show = '当前浏览器不支持 HLS 播放';
				return;
			}
			video.addEventListener('error', function() {
				if (!objectUrl || destroyed) return;
				try { URL.revokeObjectURL(objectUrl); } catch (e) {}
				objectUrl = null;
				video.src = url;
			}, false);
			fetchPlaylist(core.path2url(path), path).then(function(playlistUrl) {
				if (destroyed) {
					try { URL.revokeObjectURL(playlistUrl); } catch (e) {}
					return;
				}
				objectUrl = playlistUrl;
				video.src = objectUrl;
			}).catch(function() {
				if (!destroyed) video.src = url;
			});
		};

		if (!window.Hls || !Hls.isSupported()) {
			useNative();
			return;
		}

		hls = new Hls({
			enableWorker: false,
			lowLatencyMode: false
		});

		hls.on(Hls.Events.ERROR, function(event, data) {
			if (!data || !data.fatal) return;
			if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
				try { hls.startLoad(); return; } catch (e) {}
			}
			if (data.type === Hls.ErrorTypes.MEDIA_ERROR) {
				try { hls.recoverMediaError(); return; } catch (e) {}
			}
			art.notice.show = 'HLS 加载失败: ' + (data.details || '');
		});

		fetchPlaylist(core.path2url(path), path).then(function(playlistUrl) {
			if (destroyed) {
				try { URL.revokeObjectURL(playlistUrl); } catch (e) {}
				return;
			}
			objectUrl = playlistUrl;
			hls.loadSource(objectUrl);
			hls.attachMedia(video);
		}).catch(function() {
			if (destroyed || !hls) return;
			hls.loadSource(url);
			hls.attachMedia(video);
		});
	};

	var createFlv = function(video, url, art) {
		if (!window.flvjs || !flvjs.isSupported()) {
			art.notice.show = '当前浏览器不支持 FLV 播放';
			return;
		}

		var player = flvjs.createPlayer({
			type: 'flv',
			url: url,
			isLive: false,
			hasAudio: true,
			hasVideo: true
		}, {
			enableStashBuffer: false,
			stashInitialSize: 128,
			lazyLoad: false
		});

		player.on(flvjs.Events.ERROR, function(errorType, errorDetail) {
			art.notice.show = 'FLV 加载失败: ' + (errorDetail || errorType || '');
		});
		player.attachMediaElement(video);
		player.load();

		art.on('destroy', function() {
			try {
				player.pause();
				player.unload();
				player.detachMediaElement();
				player.destroy();
			} catch (e) {}
		});
	};

	var danmakuKey = function(path) {
		return DANMAKU_STORAGE_PREFIX + String(path || '');
	};

	var loadDanmaku = function(path) {
		try {
			var raw = localStorage.getItem(danmakuKey(path));
			var list = raw ? JSON.parse(raw) : [];
			return Object.prototype.toString.call(list) === '[object Array]' ? list : [];
		} catch (e) {
			return [];
		}
	};

	var saveDanmaku = function(path, item) {
		if (!item || !item.text) return;
		var list = loadDanmaku(path);
		list.push({
			text: String(item.text),
			mode: item.mode,
			color: item.color,
			time: item.time,
			border: true
		});
		if (list.length > DANMAKU_MAX) list = list.slice(list.length - DANMAKU_MAX);
		list.sort(function(a, b) {
			return (a.time || 0) - (b.time || 0);
		});
		try {
			localStorage.setItem(danmakuKey(path), JSON.stringify(list));
		} catch (e) {}
	};

	var createDialog = function(title, onClose) {
		var dialog = $.dialog({
			simple: true,
			ico: core.icon('mp4'),
			title: title,
			width: '70%',
			height: '60%',
			content: '<div class="artplayer-app" style="width:100%;height:100%;background:#000;"></div>',
			resize: true,
			padding: 0,
			fixed: true,
			close: function() {
				if (onClose) onClose();
			}
		});
		dialog.DOM.wrap.addClass('artplayer-dialog');
		return dialog.DOM.wrap.find('.artplayer-app');
	};

	var fitDialog = function(art, $target) {
		var video = art.video;
		var width = video.videoWidth || 16;
		var height = video.videoHeight || 9;
		if (!width || !height) return;

		var maxWidth = $(window).width() * 0.9;
		var maxHeight = $(window).height() * 0.9;
		var ratio = width / height;
		var playerWidth = maxWidth;
		var playerHeight = playerWidth / ratio;
		if (playerHeight > maxHeight) {
			playerHeight = maxHeight;
			playerWidth = playerHeight * ratio;
		}

		var dialog = $target.parents('.artplayer-dialog').data('artDialog');
		if (!dialog) return;
		dialog.size(playerWidth, playerHeight).position(
			($(window).width() - playerWidth) / 2,
			($(window).height() - playerHeight) / 2
		);
		setTimeout(function() {
			try { art.emit('resize'); } catch (e) {}
		}, 0);
	};

	var playStart = function(appStatic, videoInfo) {
		if (!window.Artplayer) {
			tips('ArtPlayer 加载失败');
			return;
		}

		var art = null;
		var subtitleUrl = null;
		var subtitleInput = null;

		var releaseSubtitle = function() {
			if (subtitleUrl) {
				try { URL.revokeObjectURL(subtitleUrl); } catch (e) {}
				subtitleUrl = null;
			}
		};

		var setSubtitle = function(subtitle) {
			if (!art || !art.subtitle || !subtitle || !subtitle.text) return false;
			var url;
			try {
				url = URL.createObjectURL(new Blob([subtitle.text], {
					type: 'text/plain;charset=utf-8'
				}));
			} catch (e) {
				return false;
			}
			releaseSubtitle();
			subtitleUrl = url;
			try {
				art.subtitle.switch(url, {
					type: subtitle.type,
					name: subtitle.name || '字幕',
					encoding: 'utf-8'
				});
			} catch (e) {
				releaseSubtitle();
				return false;
			}
			return true;
		};

		var autoLoadSubtitle = function() {
			if (!art) return;
			var task = resolveSubtitle(videoInfo.path);
			if (!task || !task.then) return;
			task.then(function(subtitle) {
				if (!art) return;
				if (!subtitle) {
					tips('未找到字幕：请确认字幕与视频同目录且以视频名开头（如 ' +
						pathName(pathBase(videoInfo.path)) + '.vtt、' +
						pathName(pathBase(videoInfo.path)) + '.chs.srt），或在播放器设置里手动加载');
					return;
				}
				setSubtitle(subtitle);
			}).catch(function() {});
		};

		var pickLocalSubtitle = function() {
			if (!art) return;
			if (!subtitleInput) {
				subtitleInput = document.createElement('input');
				subtitleInput.type = 'file';
				subtitleInput.accept = '.vtt,.srt,.ass,.ssa,text/vtt,text/plain';
				subtitleInput.style.display = 'none';
				subtitleInput.addEventListener('change', function() {
					var file = subtitleInput.files && subtitleInput.files[0];
					subtitleInput.value = '';
					if (!file) return;
					var ext = pathExt(file.name);
					if (SUBTITLE_TYPES.indexOf(ext) < 0) {
						tips('不支持的字幕格式：.' + ext);
						return;
					}
					var reader = new FileReader();
					reader.onload = function() {
						var text = decodeSubtitleText(reader.result);
						if (!isSubtitleText(text, ext)) {
							tips('字幕文件内容无效：' + file.name);
							return;
						}
						if (setSubtitle({ text: text, type: ext, name: file.name })) {
							tips('已加载字幕：' + file.name);
						}
					};
					reader.onerror = function() {
						tips('字幕文件读取失败');
					};
					reader.readAsArrayBuffer(file);
				}, false);
				document.body.appendChild(subtitleInput);
			}
			subtitleInput.click();
		};

		var $target = createDialog(videoInfo.name, function() {
			if (art) {
				try { art.destroy(); } catch (e) {}
				art = null;
			}
		});

		var type = videoInfo.ext;
		if (type === 'm3u8') {
			type = 'm3u8';
		} else if (type === 'flv' || type === 'f4v') {
			type = 'flv';
		}

		var options = {
			container: $target.get(0),
			url: videoInfo.url,
			type: type,
			theme: '#f60',
			lang: pageLang(),
			autoplay: !!window.ArtPlayerAutoplay,
			autoSize: true,
			autoMini: false,
			loop: false,
			flip: true,
			playbackRate: true,
			aspectRatio: true,
			setting: true,
			hotkey: true,
			pip: true,
			mutex: true,
			fullscreen: true,
			fullscreenWeb: true,
			miniProgressBar: true,
			subtitleOffset: true,
			playsInline: true,
			settings: [{
				html: '自动匹配字幕',
				tooltip: '查找与视频同名的 vtt/srt/ass 字幕',
				onClick: function() { autoLoadSubtitle(); return ''; }
			}, {
				html: '加载本地字幕',
				tooltip: '选择本地的 vtt/srt/ass 字幕文件',
				onClick: function() { pickLocalSubtitle(); return ''; }
			}],
			customType: {
				m3u8: function(video, url, player) {
					createHls(video, url, videoInfo.path, player);
				},
				flv: function(video, url, player) {
					createFlv(video, url, player);
				}
			}
		};

		if (window.ArtPlayerDanmaku && window.artplayerPluginDanmuku) {
			options.plugins = [window.artplayerPluginDanmuku({
				danmuku: loadDanmaku(videoInfo.path),
				speed: 5,
				margin: [10, '25%'],
				opacity: 1,
				color: '#FFFFFF',
				mode: 0,
				modes: [0, 1, 2],
				fontSize: 25,
				antiOverlap: true,
				synchronousPlayback: false,
				emitter: true,
				maxLength: 200,
				lockTime: 5,
				theme: 'dark',
				beforeEmit: function(danmu) {
					saveDanmaku(videoInfo.path, danmu);
					return true;
				}
			})];
		}

		try {
			art = new Artplayer(options);
		} catch (error) {
			tips('ArtPlayer 初始化失败: ' + (error && error.message ? error.message : error));
			try {
				var dialog = $target.parents('.artplayer-dialog').data('artDialog');
				if (dialog && dialog.close) dialog.close();
			} catch (e) {}
			return;
		}

		art.on('destroy', function() {
			releaseSubtitle();
			if (subtitleInput && subtitleInput.parentNode) {
				subtitleInput.parentNode.removeChild(subtitleInput);
			}
			subtitleInput = null;
		});

		if (window.ArtPlayerSubtitle) {
			autoLoadSubtitle();
		}

		art.on('video:loadedmetadata', function() {
			fitDialog(art, $target);
		});
	};

	var playReady = function(appStatic, videoInfo) {
		require.async([
			appStatic + 'ArtPlayer/artplayer.js',
			appStatic + 'ArtPlayer/artplayer-plugin-danmuku.js',
			appStatic + 'ArtPlayer/lib/hls.min.js',
			appStatic + 'ArtPlayer/lib/flv.min.js'
		], function() {
			playStart(appStatic, videoInfo);
		});
	};

	return {
		play: playReady
	};
});
