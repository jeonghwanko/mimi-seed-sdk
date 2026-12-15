extends SceneTree

func _initialize() -> void:
	var api = load(ProjectSettings.globalize_path("res://").path_join("../mimi_games.gd"))
	var rows := [{"stat":"crafts", "n":3, "play":"play_id_1", "apple":"crafts.3"}]
	var ok: bool = api != null and api.earned({"crafts": 3}, rows, "play") == ["play_id_1"]
	ok = ok and api.earned({"crafts": 4}, rows, "apple") == ["crafts.3"]
	for bad in [null, -1, 2, 3.5, "3", NAN, INF]:
		ok = ok and api.earned({"crafts": bad}, rows, "apple").is_empty()
	var bridge = api.new()
	ok = ok and bridge._profile("same", true, "one")
	ok = ok and bridge._banner(Array(["old"], TYPE_STRING, &"", null), 0) == ""
	ok = ok and bridge._banner(Array(["new"], TYPE_STRING, &"", null), 1) == "new"
	ok = ok and bridge._banner(Array(["next"], TYPE_STRING, &"", null), 1000) == ""
	ok = ok and bridge._profile("same", true, "two")
	ok = ok and bridge._banner(Array(["old", "new"], TYPE_STRING, &"", null), 300000) == ""
	ok = ok and bridge._banner(Array(["a", "b"], TYPE_STRING, &"", null), 300001) == ""
	bridge.banner_interval_ms = 0
	ok = ok and bridge._banner(Array(["another"], TYPE_STRING, &"", null), 500000) == ""
	print("Platform tests passed" if ok else "Platform failure")
	quit(0 if ok else 1)
