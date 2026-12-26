import React, { useState } from "react";
import {
  Alert,
  Pressable,
  ScrollView,
  Switch,
  Text,
  TextInput,
  View,
} from "react-native";
import { File, Paths } from "expo-file-system";
import { getDocumentAsync } from "expo-document-picker";
import { shareAsync } from "expo-sharing";
import { backup } from "./engine";
import Pairing from "./Pairing";
import type { Preferences, Snapshot } from "./types";

type Props = {
  data: Snapshot;
  dark: boolean;
  onSave: (p: Preferences) => void;
  onRecover: (json: string) => void;
  onRefresh: () => void;
};
export default function Settings({ data, dark, onSave, onRecover, onRefresh }: Props) {
  const [p, set] = useState(data.prefs);
  const color = dark ? "#F5F6F2" : "#19261F",
    accent = dark ? "#90DEBC" : "#196B52",
    muted = dark ? "#AFB9B3" : "#56645A";
  const panel = {
    backgroundColor: dark ? "#1D2521" : "#EFEEE8",
    padding: 17,
    borderRadius: 18,
    gap: 14,
  };
  const row = {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: 10,
  } as const;
  const title = { color, fontWeight: "600", fontSize: 17 } as const;
  const label = { color: muted, fontSize: 14, lineHeight: 20 };
  function update(patch: Partial<Preferences>) {
    const next = { ...p, ...patch };
    set(next);
    onSave({
      ...next,
      examDate: data.prefs.examDate,
      examSubject: data.prefs.examSubject,
    });
  }
  function step(
    key: "retention" | "newLimit" | "minutes",
    name: string,
    delta: number,
    min: number,
    max: number,
  ) {
    const value = p[key];
    return (
      <View style={row}>
        <Text style={[title, { flex: 1 }]}>{name}</Text>
        {([-1, 0, 1] as const).map((d) =>
          d === 0 ? (
            <Text
              key={d}
              style={{
                color,
                minWidth: 44,
                textAlign: "center",
                fontVariant: ["tabular-nums"],
              }}
            >
              {key === "retention" ? Math.round(value * 100) + "%" : value}
            </Text>
          ) : (
            <Pressable
              key={d}
              accessibilityRole="button"
              accessibilityLabel={(d < 0 ? "Decrease " : "Increase ") + name}
              disabled={d === -1 ? value <= min : value >= max}
              style={{
                width: 44,
                height: 44,
                alignItems: "center",
                justifyContent: "center",
                borderRadius: 22,
                backgroundColor: dark ? "#29372F" : "#fff",
              }}
              onPress={() =>
                update({
                  [key]: Math.max(
                    min,
                    Math.min(max, Math.round((value + d * delta) * 100) / 100),
                  ),
                })
              }
            >
              <Text style={{ fontSize: 24, color: accent }}>
                {d < 0 ? "−" : "+"}
              </Text>
            </Pressable>
          ),
        )}
      </View>
    );
  }
  async function transfer(restore: boolean) {
    try {
      if (restore) {
        const pick = await getDocumentAsync({
          type: "application/json",
          copyToCacheDirectory: true,
        });
        if (pick.canceled) return;
        const json = await new File(pick.assets[0].uri).text();
        JSON.parse(json);
        Alert.alert(
          "Restore this backup?",
          "This replaces your current study data. Save a backup first to keep recent changes.",
          [
            { text: "Cancel", style: "cancel" },
            {
              text: "Restore",
              style: "destructive",
              onPress: () => onRecover(json),
            },
          ],
        );
      } else {
        const file = new File(Paths.cache, "study-" + Date.now() + ".json");
        file.create();
        try {
          file.write(backup());
          await shareAsync(file.uri, {
            mimeType: "application/json",
            UTI: "public.json",
          });
        } finally {
          if (file.exists) file.delete();
        }
      }
    } catch (e) {
      Alert.alert(
        "Transfer failed",
        e instanceof Error ? e.message : "Choose a valid JSON backup.",
      );
    }
  }
  function saveExam() {
    const examSubject = p.examSubject.trim(),
      examDate = p.examDate.trim();
    const date = new Date(examDate + "T00:00:00Z");
    if (
      (examSubject || examDate) &&
      (!examSubject ||
        !Number.isFinite(date.valueOf()) ||
        date.toISOString().slice(0, 10) !== examDate)
    ) {
      Alert.alert(
        "Check exam details",
        "Enter a subject and a date as YYYY-MM-DD, or clear both fields.",
      );
      return;
    }
    const next = { ...p, examSubject, examDate };
    set(next);
    onSave(next);
  }
  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ padding: 22, gap: 18, paddingBottom: 52 }}
    >
      <Text
        accessibilityRole="header"
        style={{ color, fontSize: 34, fontWeight: "700", letterSpacing: -1 }}
      >
        Settings
      </Text>
      <View style={panel}>
        <Text style={title}>Appearance</Text>
        <View style={row}>
          {(["system", "light", "dark"] as const).map((theme) => (
            <Pressable
              key={theme}
              accessibilityRole="radio"
              accessibilityState={{ checked: p.theme === theme }}
              onPress={() => update({ theme })}
              style={{
                flex: 1,
                paddingVertical: 13,
                backgroundColor: p.theme === theme ? accent : "transparent",
                borderRadius: 12,
              }}
            >
              <Text
                style={{
                  textAlign: "center",
                  textTransform: "capitalize",
                  fontWeight: "600",
                  color:
                    p.theme === theme ? (dark ? "#111513" : "white") : color,
                }}
              >
                {theme}
              </Text>
            </Pressable>
          ))}
        </View>
      </View>
      <View style={panel}>
        {step("newLimit", "New cards per day", 1, 0, 200)}
        {step("minutes", "Daily minutes", 5, 5, 240)}
        {step("retention", "Target retention", 0.01, 0.7, 0.97)}
        <Text style={label}>
          Higher retention schedules more frequent reviews.
        </Text>
      </View>
      <View style={panel}>
        <View style={row}>
          <Text style={[title, { flex: 1 }]}>Accept confident imports</Text>
          <Switch
            accessibilityLabel="Accept confident imports"
            value={p.autoApprove}
            onValueChange={(autoApprove) => update({ autoApprove })}
          />
        </View>
        <Text style={label}>
          Turn off to check new suggestions in Library before studying.
        </Text>
      </View>
      <View style={panel}>
        <Text style={title}>Upcoming exam</Text>
        {(["examSubject", "examDate"] as const).map((key, i) => (
          <TextInput
            key={key}
            accessibilityLabel={i ? "Exam date" : "Exam subject"}
            placeholder={i ? "YYYY-MM-DD" : "Exact subject name"}
            placeholderTextColor={muted}
            style={{
              color,
              borderBottomWidth: 0.5,
              borderColor: muted,
              paddingVertical: 12,
              fontSize: 16,
            }}
            value={p[key]}
            onChangeText={(v) => set({ ...p, [key]: v })}
          />
        ))}
        <Pressable
          accessibilityRole="button"
          onPress={saveExam}
          style={{ paddingVertical: 12 }}
        >
          <Text style={{ color: accent, fontWeight: "700" }}>
            {data.prefs.examDate === p.examDate &&
            data.prefs.examSubject === p.examSubject &&
            p.examDate
              ? "Exam saved"
              : "Save exam"}
          </Text>
        </Pressable>
      </View>
      <Pairing dark={dark} onRefresh={onRefresh} />
      <View style={panel}>
        <Text style={title}>Local data</Text>
        <Text style={label}>
          Backups include your notes and review history in readable JSON. Keep
          them somewhere private.
        </Text>
        {["Save backup", "Restore from backup"].map((t, i) => (
          <Pressable
            key={t}
            accessibilityRole="button"
            style={{ paddingVertical: 12 }}
            onPress={() => transfer(!!i)}
          >
            <Text style={{ color: accent, fontSize: 16, fontWeight: "600" }}>
              {t}
            </Text>
          </Pressable>
        ))}
      </View>
    </ScrollView>
  );
}
