extends RefCounted
## No game account, cloud token, purchase or score submission access.
var android: Object
var ios := ""
var alias := ""
var available := false
var _last := ""
var _retry := 0

func start(path: String) -> void:
	if OS.has_feature("android") and Engine.has_singleton("MimiGames"):
		android = Engine.get_singleton("MimiGames")
		android.authenticate(false)
	elif OS.has_feature("ios"):
		ios = path

func poll() -> bool:
	var name := ""
	var enabled := android != null
	if android != null:
		name = android.nickname()
	elif ios != "" and OS.get_environment("MIMI_GAME_CENTER") == "1":
		enabled = true
		if FileAccess.file_exists(ios + ".games"):
			name = FileAccess.get_file_as_string(ios + ".games")
	name = name.replace("\n", " ").replace("\r", " ").strip_edges().left(24)
	if alias == name and available == enabled:
		return false
	available = enabled
	alias = name
	_last = ""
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

func sync(metrics: Dictionary, rows: Array) -> void:
	if alias.is_empty() or not available:
		return
	var ids := earned(metrics, rows, "play" if android != null else "apple")
	var payload := JSON.stringify(ids)
	if ids.is_empty() or (_last == payload and Time.get_ticks_msec() < _retry):
		return
	_last = payload
	_retry = Time.get_ticks_msec() + 60000
	if android != null:
		for id in ids:
			android.unlock(id)
	else:
		_write(".unlocks", payload)
