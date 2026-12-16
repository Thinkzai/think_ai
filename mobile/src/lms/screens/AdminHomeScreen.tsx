import { ContextQualityPanel } from "./ContextQualityPanel";
import { useState } from "react";
import { Text, View } from "react-native";
import { AppButton } from "@/components/common/AppButton";
import { signOut } from "@/api/session";
import type { ScreenProps } from "@/navigation/types";
import { lmsApi } from "../api";
import { useLms } from "../LmsProvider";
import { roleHome } from "../access";
import { Card, Field, Message, Screen, useLmsStyles } from "../ui";
import { CopilotFeedbackDashboard } from '@/screens/staff/CopilotFeedbackDashboard';
import { CopilotUsageDashboard } from '@/screens/staff/CopilotUsageDashboard';
import { CopilotConfigEntry } from '@/screens/staff/CopilotConfigEntry';
export function AdminHomeScreen({ navigation }: ScreenProps<"AdminHome">) {
  const styles = useLmsStyles();
  const { account } = useLms();
  return (
    <Screen title="Admin workspace">
      <Card>
        <Text style={styles.heading}>
          Welcome, {account?.name || "Administrator"}
        </Text>
        <Text style={styles.muted}>
          Manage learning analytics and reporting for your organization.
        </Text>
        <Text style={styles.badge}>{account?.role}</Text>
      </Card>
      <Card>
        <Text style={styles.heading}>Analytics and reports</Text>
        <Text style={styles.text}>
          Review enrollment, completion, scores, activity and attendance. Filter
          course performance, export CSV/PDF reports and check scheduled
          delivery.
        </Text>
        <AppButton
          title="Open analytics and reports"
          onPress={() => navigation.navigate("Analytics")}
        />
      </Card>
      <Card>
        <Text style={styles.heading}>Teaching and operations</Text>
        <Text style={styles.text}>
          Open attendance, grading, live session and role tools available to staff.
        </Text>
        <AppButton
          title="Open teaching tools"
          onPress={() => navigation.navigate("StaffTools")}
        />
      </Card>
      <CopilotFeedbackDashboard />
      <CopilotUsageDashboard />
      <CopilotConfigEntry onOpen={() => navigation.navigate('CopilotConfig')} />
      <ContextQualityPanel />
      <View style={styles.row}>
        <AppButton
          title="My account"
          variant="secondary"
          onPress={() => navigation.navigate("Account")}
        />
        <AppButton
          title="Sign out"
          variant="secondary"
          onPress={() => void signOut()}
        />
      </View>
    </Screen>
  );
}
export function AccountScreen() {
  const styles = useLmsStyles();
  const { account, refreshAccess } = useLms();
  const [name, setName] = useState(account?.name || "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  async function save() {
    setBusy(true);
    setMessage("");
    try {
      await lmsApi.updateName(name.trim());
      await refreshAccess();
      setMessage("Account updated.");
    } catch (error) {
      setMessage(
        error instanceof Error
          ? error.message
          : "Account could not be updated.",
      );
    } finally {
      setBusy(false);
    }
  }
  return (
    <Screen title="My account">
      <Card>
        <Text style={styles.text}>{account?.email}</Text>
        <Text style={styles.badge}>{account?.role}</Text>
        <Field label="Display name" value={name} onChangeText={setName} />
        <AppButton
          title="Save account"
          loading={busy}
          disabled={!name.trim()}
          onPress={() => void save()}
        />
        {message ? <Message text={message} /> : null}
      </Card>
      <AppButton title="Sign out" variant="secondary" onPress={() => void signOut()} />
    </Screen>
  );
}
export function SignInScreen({ navigation }: ScreenProps<"SignIn" | "Login">) {
  const { session, account } = useLms();
  return (
    <Screen title="Sign in">
      {session.token ? (
        <AppButton
          title="Open my workspace"
          onPress={() => navigation.replace(roleHome(account?.role))}
        />
      ) : null}
    </Screen>
  );
}
