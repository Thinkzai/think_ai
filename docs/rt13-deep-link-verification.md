# RT13 Android deep-link verification

This check requires an Android QA build containing these changes, a connected device or emulator with Android platform-tools (`adb`), and an authorized learner account with access to the test records. Remote push tests require a development or standalone build, valid push configuration, and a real registered device; Expo Go cannot verify remote push on Android. Use test data only.

1. Install the QA build and confirm `adb devices` reports the intended device as `device`. Replace the IDs below with actual authorized test IDs.
2. Open each link while signed in:

   ```powershell
   adb shell am start -W -a android.intent.action.VIEW -d "thinkz://course/5" com.thinkzai.mobile
   adb shell am start -W -a android.intent.action.VIEW -d "thinkz://forum/thread/THREAD_ID" com.thinkzai.mobile
   adb shell am start -W -a android.intent.action.VIEW -d "thinkz://assessment/ASSESSMENT_ID" com.thinkzai.mobile
   adb shell am start -W -a android.intent.action.VIEW -d "thinkz://live/SESSION_ID" com.thinkzai.mobile
   ```

   Confirm the target matches the ID. For the assessment, select an accessible course and confirm the actual assessment opens; the ID must be a positive integer. Confirm `thinkzai://` links continue to work too.
3. Sign out. Open each link again, sign in as the authorized learner, and confirm the intended destination is restored. Repeat an admin-only link with a learner account and confirm access is not granted.
4. Send an authorized test push with a `data.url` containing one of the links above. Tap it while the app is open, backgrounded, and fully closed. Confirm the correct destination opens after sign-in where needed. Repeat with `data.link` containing a relative path such as `/live/SESSION_ID`.
5. Confirm malformed IDs and an unrelated or lookalike HTTPS hostname do not open a destination. Record the build version, device, test IDs, results, and any error messages without recording tokens or passwords.

The Expo config plugin can be checked locally, but this does not prove the installed APK contains the configuration or that push delivery works.
