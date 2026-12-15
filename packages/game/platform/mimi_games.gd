extends RefCounted
## No game account, cloud token, purchase or score submission access.
var android: Object
var ios := ""
var alias := ""
var available := false
var _session := ""
var _last := ""
var _retry := 0
var banner_interval_ms := 180000
var _banner_after := 0
var _observed := {}
var _baseline := false

func start(path: String) -> void:
	if OS.has_feature("android") and Engine.has_singleton("MimiGames"):
		android = Engine.get_singleton("MimiGames")
		android.authenticate(false)
	elif OS.has_feature("ios"):
		ios = path

func poll() -> bool:
	var name := ""
	var session := ""
	var enabled := android != null
	if android != null:
		name = android.nickname()
	elif ios != "" and OS.get_environment("MIMI_GAME_CENTER") == "1":
		enabled = true
		if FileAccess.file_exists(ios + ".games"):
			var json := JSON.new()
			if json.parse(FileAccess.get_file_as_string(ios + ".games")) == OK and json.data is Dictionary:
				if json.data.get("session") is String and json.data.session.length() == 36 and json.data.get("alias") is String:
					session = json.data.session
					name = json.data.alias
	return _profile(name, enabled, session)

func _profile(name: String, enabled: bool, session: String) -> bool:
	name = name.replace("\n", " ").replace("\r", " ").strip_edges().left(24)
	if alias == name and available == enabled and _session == session:
		return false
	_session = session
	available = enabled
	alias = name
	_last = ""
	_observed.clear()
	_baseline = false
	return true

func show(action: String) -> void:
	if not available or action not in ["login", "boards", "achievements"]:
		return
	if android != null:
		if action == "login":
			android.authenticate(true)
		else:
			android.showGames(action == "boards")
	else:
		_write(".gamescmd", action)

func _write(ext: String, content: String) -> void:
	var path := ios + ext
	var file := FileAccess.open(path + ".tmp", FileAccess.WRITE)
	if file == null:
		return
	file.store_string(content)
	file.close()
	DirAccess.rename_absolute(path + ".tmp", path)

static func earned(metrics: Dictionary, rows: Array, key: String) -> Array[String]:
	var ids: Array[String] = []
	for row in rows:
		var value: Variant = metrics.get(row.stat)
		if typeof(value) not in [TYPE_INT, TYPE_FLOAT]:
			continue
		if not is_finite(value) or value != floor(value) or value < row.n or value > 100000000:
			continue
		ids.append(row[key])
	return ids

# Game Center catch-up, bulk restores and retries are silent. Never queue old banners.
func _banner(ids: Array[String], now: int) -> String:
	var fresh := ""
	var count := 0
	for id in ids:
		if not _observed.has(id):
			_observed[id] = true
			fresh = id
			count += 1
	var show := _baseline and count == 1 and now >= _banner_after
	_baseline = true
	if not show or banner_interval_ms == 0:
		return ""
	_banner_after = now + banner_interval_ms
	return fresh

func sync(metrics: Dictionary, rows: Array) -> void:
	if alias.is_empty() or not available:
		return
	var ids := earned(metrics, rows, "play" if android != null else "apple")
	var now := Time.get_ticks_msec()
	var banner := _banner(ids, now) if android == null else ""
	var payload := JSON.stringify(ids)
	if ids.is_empty() or (_last == payload and now < _retry):
		return
	_last = payload
	_retry = now + 60000
	if android != null:
		for id in ids:
			android.unlock(id)
	else:
		_write(".unlocks", JSON.stringify({"session": _session, "ids": ids, "banner": banner}))
