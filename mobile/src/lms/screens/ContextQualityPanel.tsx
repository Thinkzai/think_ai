import { useEffect, useRef, useState } from "react";
import { Text } from "react-native";
import { AppButton } from "@/components/common/AppButton";
import { request } from "../api";
import { useLms } from "../LmsProvider";
import { Card, Field, Message, useLmsStyles } from "../ui";

interface ContextQuality {
  score: number;
  flagged: boolean;
  transcriptCoverage: number | null;
  issues: string[];
}

export function ContextQualityPanel() {
  const styles = useLmsStyles();
  const { session } = useLms();
  const [lessonId, setLessonId] = useState("");
  const [result, setResult] = useState<{
    token: string | null;
    lessonId: string;
    quality: ContextQuality;
  } | null>(null);
  const quality = result?.token === session.token && result.lessonId === lessonId
    ? result.quality
    : null;
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const revision = useRef(0);

  useEffect(() => {
    revision.current++;
    setResult(null);
    setError("");
    setBusy(false);
    return () => {
      revision.current++;
    };
  }, [lessonId, session.token]);

  async function checkQuality() {
    const id = Number(lessonId);
    if (!Number.isSafeInteger(id) || id <= 0) {
      setError("Enter a positive lesson ID.");
      return;
    }

    const current = ++revision.current;
    setBusy(true);
    setError("");
    setResult(null);
    try {
      const result = await request<ContextQuality>(`/copilot/context-quality/${id}`, {
        token: session.token || undefined,
        requireCurrentSession: true,
      });
      if (revision.current === current) {
        setResult({ token: session.token, lessonId, quality: result });
      }
    } catch (failure) {
      if (revision.current === current) {
        setError(failure instanceof Error ? failure.message : "Could not check lesson context.");
      }
    } finally {
      if (revision.current === current) setBusy(false);
    }
  }

  return (
    <Card>
      <Text style={styles.heading}>Copilot lesson quality</Text>
      <Text style={styles.muted}>Check transcript coverage, note freshness and assessment alignment before using lesson summaries.</Text>
      <Field label="Lesson ID" value={lessonId} onChangeText={setLessonId} keyboardType="number-pad" />
      <AppButton title="Check lesson quality" loading={busy} onPress={() => void checkQuality()} />
      {error ? <Message text={error} error /> : null}
      {quality ? (
        <>
          <Text style={styles.text}>Quality score: {quality.score}%</Text>
          <Message text={quality.flagged ? "Review required" : "Context checks passed"} error={quality.flagged} />
          <Text style={styles.muted}>
            {quality.transcriptCoverage === null ? "Transcript coverage unavailable" : `Transcript coverage: ${quality.transcriptCoverage.toFixed(1)}%`}
          </Text>
          {quality.issues.map(issue => <Message key={issue} text={issue} />)}
        </>
      ) : null}
    </Card>
  );
}
