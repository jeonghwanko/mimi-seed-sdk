extends SceneTree

func _initialize() -> void:
	var api = load(ProjectSettings.globalize_path("res://").path_join("../mimi_games.gd"))
	var rows := [{"stat":"crafts", "n":3, "play":"play_id_1", "apple":"crafts.3"}]
	var ok: bool = api != null and api.earned({"crafts": 3}, rows, "play") == ["play_id_1"]
	ok = ok and api.earned({"crafts": 4}, rows, "apple") == ["crafts.3"]
	for bad in [null, -1, 2, 3.5, "3", NAN, INF]:
		ok = ok and api.earned({"crafts": bad}, rows, "apple").is_empty()
	print("Platform tests passed" if ok else "Platform failure")
	quit(0 if ok else 1)
