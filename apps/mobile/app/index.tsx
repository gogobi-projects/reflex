import React, { useEffect, useCallback } from "react";
import {
  Alert,
  AppState,
  Pressable,
  Text,
  View,
  useColorScheme,
  KeyboardAvoidingView,
  Platform,
} from "react-native";
import { StatusBar } from "expo-status-bar";
import { SafeAreaView } from "react-native-safe-area-context";
import { Ionicons } from "@expo/vector-icons";
import { openDatabaseSync } from "expo-sqlite";
import { create } from "zustand";
import * as engine from "../src/engine";
import Feed from "../src/Feed";
import Library from "../src/Library";
import ImportScreen from "../src/ImportScreen";
import Insights from "../src/Insights";
import Settings from "../src/Settings";
import type { Snapshot, Batch, Action } from "../src/types";

const tabs = ["Feed", "Library", "Import", "Insights", "Settings"] as const;
type Tab = (typeof tabs)[number];
const icons = [
  "layers-outline",
  "albums-outline",
  "add-circle-outline",
  "stats-chart-outline",
  "options-outline",
] as const;
const useApp = create<{ tab: Tab; data?: Snapshot; error?: string }>(() => ({
  tab: "Feed",
}));
const go = (tab: Tab) => useApp.setState({ tab });
const refresh = () =>
  useApp.setState({ data: engine.snapshot(), error: undefined });
const message = (e: unknown) =>
  e instanceof Error ? e.message : "Please try again.";
function change(fn: () => void) {
  try {
    fn();
    refresh();
  } catch (e) {
    Alert.alert("Could not save", message(e));
  }
}
function start() {
  try {
    const db = openDatabaseSync("study.sqlite");
    engine.init(db);
    db.execSync(
      "CREATE TABLE IF NOT EXISTS app_start (id INTEGER PRIMARY KEY)",
    );
    if (!db.getFirstSync("SELECT id FROM app_start WHERE id=1")) {
      engine.ingest({
        version: 1,
        subject: "Biology",
        source: "Sample · Cell biology",
        cards: [
          {
            key: "osmosis",
            question: "What moves across a membrane during osmosis?",
            answer: "Water",
            explanation:
              "Water moves through a selectively permeable membrane toward the side with lower water potential.",
            excerpt:
              "Osmosis is the net movement of water through a selectively permeable membrane from higher to lower water potential.",
            location: "Transport · paragraph 1",
            generator: "sample",
            confidence: 1,
          },
        ],
      });
      db.execSync("INSERT OR IGNORE INTO app_start VALUES(1)");
    }
    refresh();
  } catch (e) {
    useApp.setState({ error: message(e) });
  }
}
function accept(batch: Batch) {
  // ImportScreen owns validation errors and keeps the draft available for retry.
    const count = engine.ingest(batch);
    const next = engine.snapshot();
    const waiting = next.pending.filter(
      (c) => c.source === batch.source && c.subject === batch.subject,
    ).length;
    useApp.setState({data:next,tab:waiting ? "Library" : "Feed"});
    Alert.alert(
      count ? "Import saved" : "No new cards",
      count +
        (batch.complete ? " changes saved. " : " new or updated. ") +
        (waiting
          ? waiting + " awaiting review in Library."
          : "Your study queue is up to date."),
    );
}
function grade(id: string, action: Action, ms: number) {
  change(() => engine.act(id, action, ms));
}
function bookmark(id: string) {
  change(() => engine.bookmark(id));
}
export default function Home() {
  const { tab, data, error } = useApp();
  const scheme = useColorScheme();
  const dark =
    data?.prefs.theme === "dark" ||
    ((data?.prefs.theme ?? "system") === "system" && scheme === "dark");
  const backgroundColor = dark ? "#111513" : "#F9F8F3";
  const accent = dark ? "#90DEBC" : "#196B52";
  const openImport = useCallback(() => go("Import"), []);
  useEffect(() => {
    start();
    const resume = AppState.addEventListener("change", (state) => {
      if (state === "active" && useApp.getState().data) change(() => {});
    });
    const timer = setInterval(() => {
      const s = useApp.getState();
      if (
        s.tab === "Feed" &&
        s.data &&
        !s.data.queue.length &&
        AppState.currentState === "active"
      )
        change(() => {});
    }, 15000);
    return () => {
      resume.remove();
      clearInterval(timer);
    };
  }, []);
  return (
    <SafeAreaView style={{ flex: 1, backgroundColor }}>
      <StatusBar style={dark ? "light" : "dark"} />
      {!data ? (
        <View style={{ flex: 1, padding: 30, justifyContent: "center" }}>
          <Text style={{ color: accent }}>
            {error ?? "Opening your library…"}
          </Text>
          {error && (
            <Pressable accessibilityRole="button" onPress={start}>
              <Text style={{ paddingVertical: 20, color: accent }}>Retry</Text>
            </Pressable>
          )}
        </View>
      ) : (
        <>
          <KeyboardAvoidingView
            style={{ flex: 1 }}
            behavior={Platform.OS === "ios" ? "padding" : undefined}
          >
            {tab === "Feed" && (
              <Feed
                data={data}
                dark={dark}
                onAction={grade}
                onBookmark={bookmark}
                onImport={openImport}
              />
            )}
            {tab === "Library" && (
              <Library
                data={data}
                dark={dark}
                onBookmark={bookmark}
                onDecide={(...args) => change(() => engine.decide(...args))}
              />
            )}
            {tab === "Import" && <ImportScreen dark={dark} onImport={accept} />}
            {tab === "Insights" && <Insights data={data} dark={dark} />}
            {tab === "Settings" && (
              <Settings
                onRefresh={refresh}
                data={data}
                dark={dark}
                onSave={(p) => change(() => engine.configure(p))}
                onRecover={(json) =>
                  change(() => {
                    engine.recover(json);
                    go("Library");
                  })
                }
              />
            )}
          </KeyboardAvoidingView>
          <View
            style={{
              flexDirection: "row",
              borderTopWidth: 0.5,
              borderColor: dark ? "#333B37" : "#DADDD6",
              paddingTop: 5,
            }}
          >
            {tabs.map((name, i) => {
              const selected = name === tab;
              const color = selected ? accent : dark ? "#A6B1A9" : "#636A66";
              return (
                <Pressable
                  key={name}
                  accessibilityRole="tab"
                  accessibilityState={{ selected }}
                  accessibilityLabel={name}
                  onPress={() => go(name)}
                  style={{
                    flex: 1,
                    minHeight: 54,
                    alignItems: "center",
                    justifyContent: "center",
                    gap: 4,
                  }}
                >
                  <Ionicons name={icons[i]} size={24} color={color} />
                  <Text
                    maxFontSizeMultiplier={1.4}
                    style={{
                      fontSize: 11,
                      color,
                      fontWeight: selected ? "700" : "500",
                    }}
                  >
                    {name}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </>
      )}
    </SafeAreaView>
  );
}
