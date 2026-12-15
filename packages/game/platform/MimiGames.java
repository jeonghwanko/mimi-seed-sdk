package io.mimiseed.games;

import android.app.Activity;
import android.content.Intent;
import com.google.android.gms.games.PlayGames;
import com.google.android.gms.games.PlayGamesSdk;
import com.google.android.gms.tasks.Task;
import org.godotengine.godot.Godot;
import org.godotengine.godot.plugin.GodotPlugin;
import org.godotengine.godot.plugin.UsedByGodot;
import java.util.HashSet;
import java.util.Set;

// Platform identities never enter game saves or authorize purchases.
public final class MimiGames extends GodotPlugin {
    private volatile String display = "";
    private String player = "";
    private volatile int generation;
    private final Set<String> sent = new HashSet<>();

    public MimiGames(Godot godot) { super(godot); }
    @Override public String getPluginName() { return "MimiGames"; }
    @UsedByGodot public String nickname() { return display; }
    @Override public void onMainResume() { authenticate(false); }
    @Override public void onMainPause() { generation++; display = ""; }

    @UsedByGodot public void authenticate(boolean interactive) {
        Activity a = getActivity();
        if (a == null) return;
        a.runOnUiThread(() -> {
            int current = ++generation;
            display = "";
            try {
                PlayGamesSdk.initialize(a);
                var client = PlayGames.getGamesSignInClient(a);
                (interactive ? client.signIn() : client.isAuthenticated()).addOnSuccessListener(a, result -> {
                    if (current != generation || !result.isAuthenticated()) return;
                    PlayGames.getPlayersClient(a).getCurrentPlayer().addOnSuccessListener(a, p -> {
                        if (current != generation || p == null || p.getPlayerId() == null) return;
                        if (!player.equals(p.getPlayerId())) sent.clear();
                        player = p.getPlayerId();
                        display = p.getDisplayName() == null ? "" : p.getDisplayName();
                    });
                });
            } catch (RuntimeException ignored) { display = ""; }
        });
    }

    @UsedByGodot public void showGames(boolean boards) {
        Activity a = getActivity();
        if (a == null) return;
        a.runOnUiThread(() -> {
            if (display.isEmpty()) return;
            int current = generation;
            try {
                Task<Intent> intent = boards ? PlayGames.getLeaderboardsClient(a).getAllLeaderboardsIntent()
                    : PlayGames.getAchievementsClient(a).getAchievementsIntent();
                intent.addOnSuccessListener(a, i -> {
                    if (current == generation && i.resolveActivity(a.getPackageManager()) != null) a.startActivity(i);
                });
            } catch (RuntimeException ignored) { display = ""; }
        });
    }

    @UsedByGodot public void unlock(String id) {
        Activity a = getActivity();
        if (a == null || id == null || !id.matches("[A-Za-z0-9_-]{8,128}")) return;
        int current = generation;
        a.runOnUiThread(() -> {
            if (current != generation || display.isEmpty() || !sent.add(id)) return;
            String owner = player;
            try {
                PlayGames.getAchievementsClient(a).unlockImmediate(id).addOnCompleteListener(t -> {
                    if (owner.equals(player) && !t.isSuccessful()) sent.remove(id);
                });
            } catch (RuntimeException ignored) { sent.remove(id); }
        });
    }
}
