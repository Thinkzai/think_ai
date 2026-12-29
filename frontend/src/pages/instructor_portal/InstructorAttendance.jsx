import { AttendanceClasses } from "../../components/attendance/AttendanceViews";

// J18: the instructor sees each class's attendance first, live while it runs.
export default function InstructorAttendance() {
  return (
    <div className="p-6 max-w-7xl mx-auto space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white">Attendance</h1>
        <p className="text-xs text-slate-400 mt-1">
          Taken automatically from your live classes: joined within 1 minute of the start = Present, later = Late, never joined = Absent.
        </p>
      </div>
      <AttendanceClasses />
    </div>
  );
}
