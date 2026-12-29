import React, { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import { Award, Download, CheckCircle2, XCircle, Loader2, Share2, Briefcase, Link2Off } from 'lucide-react';
import { toast } from 'react-toastify';

import {
  generateCertificate,
  checkCertificateEligibility,
  getMyCertificates,
  shareCertificate,
  stopSharingCertificate,
} from '../../api/certificateApi';
import { getMyEnrollments } from '../../api/enrollmentApi';

const errorText = (err, fallback) => err?.response?.data?.message || fallback;

function Requirement({ met, title, detail }) {
  return (
    <div className={`p-4 rounded-2xl border flex items-center justify-between ${met ? 'bg-emerald-50 dark:bg-emerald-500/5 border-emerald-200 dark:border-emerald-500/20 text-emerald-700 dark:text-emerald-300' : 'bg-amber-50 dark:bg-amber-500/5 border-amber-200 dark:border-amber-500/20 text-amber-700 dark:text-amber-300'}`}>
      <div>
        <p className="font-bold">{title}</p>
        <p className="text-[11px] opacity-80">{detail}</p>
      </div>
      {met ? <CheckCircle2 size={18} /> : <XCircle size={18} />}
    </div>
  );
}

function CertificateCard({ certificate, onChanged }) {
  const [busy, setBusy] = useState(false);
  const share = certificate.share || { active: false };

  const startSharing = async () => {
    setBusy(true);
    try {
      const { data } = await shareCertificate(certificate.id);
      await navigator.clipboard?.writeText(data.data.shareUrl).catch(() => {});
      toast.success('Share link created and copied.');
      onChanged();
    } catch (err) {
      toast.error(errorText(err, 'Could not create a share link.'));
    } finally {
      setBusy(false);
    }
  };

  const addToLinkedIn = async () => {
    try {
      const { data } = await shareCertificate(certificate.id);
      window.open(data.data.linkedInUrl, '_blank', 'noopener');
      onChanged();
    } catch (err) {
      toast.error(errorText(err, 'Could not open LinkedIn.'));
    }
  };

  const stopSharing = async () => {
    setBusy(true);
    try {
      await stopSharingCertificate(certificate.id);
      toast.success('Share link turned off.');
      onChanged();
    } catch (err) {
      toast.error(errorText(err, 'Could not turn off the share link.'));
    } finally {
      setBusy(false);
    }
  };

  const button = 'px-4 py-2.5 rounded-2xl text-[11px] font-bold uppercase tracking-wider transition flex items-center gap-2 cursor-pointer disabled:opacity-50';

  return (
    <div className="p-8 rounded-3xl bg-gradient-to-br from-slate-900 via-slate-900 to-emerald-950 border border-emerald-500/30 text-white shadow-2xl flex flex-col items-center text-center space-y-4">
      <Award size={48} className="text-emerald-400" />
      <div className="space-y-1">
        <h2 className="text-xl font-bold font-fraunces">Certificate Awarded</h2>
        <p className="text-xs font-mono text-slate-300">Certificate No: <span className="text-emerald-400">{certificate.certificateNo}</span></p>
        {certificate.issuedAt && (
          <p className="text-[11px] text-slate-400">Issued {new Date(certificate.issuedAt).toLocaleDateString()}</p>
        )}
      </div>
      <p className="text-xs text-slate-400 max-w-md">
        Congratulations {certificate.studentName}! You have successfully completed <span className="text-white font-semibold">{certificate.courseName}</span>.
      </p>

      <div className="flex flex-wrap justify-center gap-2">
        {certificate.downloadUrl ? (
          <a href={certificate.downloadUrl} target="_blank" rel="noreferrer"
            className={`${button} bg-gradient-to-r from-emerald-600 to-teal-600 hover:from-emerald-500 hover:to-teal-500 shadow-lg shadow-emerald-500/20`}>
            <Download size={16} /> Download PDF
          </a>
        ) : (
          <span className="text-xs text-amber-300">The PDF is being prepared. Refresh in a moment.</span>
        )}
        <button type="button" onClick={addToLinkedIn} disabled={busy || !certificate.downloadUrl}
          className={`${button} bg-[#0a66c2] hover:bg-[#0b75de]`}>
          <Briefcase size={16} /> Add to LinkedIn
        </button>
        {share.active ? (
          <button type="button" onClick={stopSharing} disabled={busy} className={`${button} bg-slate-700 hover:bg-slate-600`}>
            <Link2Off size={16} /> Stop sharing
          </button>
        ) : (
          <button type="button" onClick={startSharing} disabled={busy || !certificate.downloadUrl} className={`${button} bg-slate-700 hover:bg-slate-600`}>
            <Share2 size={16} /> Share link
          </button>
        )}
      </div>

      {share.active && share.url && (
        <div className="w-full max-w-lg text-left text-[11px] font-mono bg-black/30 rounded-2xl p-3 space-y-1">
          <p className="text-slate-400">Public link (anyone with it can view your certificate):</p>
          <a href={`${share.url}/pdf`} target="_blank" rel="noreferrer" className="text-emerald-300 break-all">{`${share.url}/pdf`}</a>
          <p className="text-slate-500">
            Opened {share.views || 0} time{share.views === 1 ? '' : 's'}
            {share.expiresAt ? ` · expires ${new Date(share.expiresAt).toLocaleDateString()}` : ''}
          </p>
        </div>
      )}
    </div>
  );
}

function CourseCertificate({ enrollment, certificate, onChanged }) {
  const [eligibility, setEligibility] = useState(null);
  const [generating, setGenerating] = useState(false);
  const course = enrollment.batch?.course;

  useEffect(() => {
    if (certificate) return;
    checkCertificateEligibility(enrollment.id)
      .then(({ data }) => setEligibility(data.data))
      .catch(() => setEligibility(null));
  }, [enrollment.id, certificate]);

  const getCertificate = async () => {
    setGenerating(true);
    try {
      await generateCertificate(enrollment.id);
      toast.success('Your certificate is ready. We also emailed you a download link.');
      onChanged();
    } catch (err) {
      toast.error(errorText(err, 'Could not create your certificate.'));
    } finally {
      setGenerating(false);
    }
  };

  return (
    <section className="space-y-4">
      <h3 className="text-base font-bold text-slate-900 dark:text-white">{course?.title || certificate?.courseName || `Enrollment #${enrollment.id}`}</h3>

      {certificate ? (
        <CertificateCard certificate={certificate} onChanged={onChanged} />
      ) : (
        <div className="p-6 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 shadow-md space-y-4">
          {eligibility ? (
            <div className={`grid grid-cols-1 gap-4 text-xs font-mono ${eligibility.attendance?.applicable ? 'md:grid-cols-3' : 'md:grid-cols-2'}`}>
              <Requirement met={eligibility.courseProgress.requirementMet} title="Course Completion"
                detail={`${eligibility.courseProgress.completionPercentage}% / ${eligibility.courseProgress.requiredPercentage}% required`} />
              <Requirement met={eligibility.assessments.requirementMet} title="Required Assessments"
                detail={`${eligibility.assessments.passed} of ${eligibility.assessments.total} passed`} />
              {eligibility.attendance?.applicable && (
                <Requirement met={eligibility.attendance.requirementMet} title="Live Class Attendance"
                  detail={`${eligibility.attendance.attendancePercentage}% / ${eligibility.attendance.requiredPercentage}% required`} />
              )}
            </div>
          ) : (
            <p className="text-xs text-slate-500 flex items-center gap-2"><Loader2 className="animate-spin" size={14} /> Checking your progress...</p>
          )}

          {eligibility?.eligible ? (
            <div className="text-center space-y-2">
              {enrollment.courseAccess === false && (
                <p className="text-xs text-amber-600 dark:text-amber-400">Complete the course payment to receive your certificate.</p>
              )}
              <button type="button" onClick={getCertificate} disabled={generating}
                className="mx-auto px-6 py-3 rounded-2xl bg-gradient-to-r from-emerald-600 to-teal-600 text-white text-xs font-bold uppercase tracking-wider shadow-lg shadow-emerald-500/20 hover:from-emerald-500 hover:to-teal-500 transition flex items-center gap-2 cursor-pointer disabled:opacity-60">
                {generating ? <Loader2 className="animate-spin" size={16} /> : <Award size={16} />} Get my certificate
              </button>
            </div>
          ) : eligibility && (
            <p className="text-xs text-slate-500 dark:text-slate-400 text-center">
              Finish the course and pass its assessments to unlock your certificate.
            </p>
          )}
        </div>
      )}
    </section>
  );
}

export default function CertificatePage() {
  const { enrollmentId } = useParams();
  const [enrollments, setEnrollments] = useState([]);
  const [certificates, setCertificates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);

  const load = useCallback(async () => {
    try {
      const [enrollmentRes, certificateRes] = await Promise.all([getMyEnrollments(), getMyCertificates()]);
      setEnrollments(enrollmentRes.data.data || []);
      setCertificates(certificateRes.data.data || []);
      setError(null);
    } catch (err) {
      setError(errorText(err, 'Could not load your certificates.'));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { load(); }, [load]);

  const shown = enrollmentId ? enrollments.filter((e) => String(e.id) === String(enrollmentId)) : enrollments;

  return (
    <div className="max-w-4xl mx-auto p-6 space-y-6 font-sans">
      <div className="flex items-center justify-between pb-4 border-b border-slate-200 dark:border-slate-800">
        <div>
          <span className="text-[10px] font-mono uppercase tracking-widest text-emerald-600 dark:text-emerald-400 bg-emerald-500/10 px-3 py-1 rounded-full">
            Course Completion &amp; Credentials
          </span>
          <h1 className="text-2xl font-bold tracking-tight mt-2 text-slate-900 dark:text-white" style={{ fontFamily: "Fraunces, serif" }}>
            My Certificates
          </h1>
        </div>
      </div>

      {loading ? (
        <div className="min-h-[40vh] flex items-center justify-center text-slate-400 font-mono text-xs">
          <Loader2 className="animate-spin mr-2 text-emerald-500" size={16} /> Loading your certificates...
        </div>
      ) : error ? (
        <p className="text-sm text-red-500">{error}</p>
      ) : shown.length === 0 ? (
        <div className="p-8 rounded-3xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-center space-y-3 shadow-md">
          <Award size={36} className="mx-auto text-slate-400" />
          <h3 className="text-sm font-bold text-slate-900 dark:text-white">No courses yet</h3>
          <p className="text-xs text-slate-500 dark:text-slate-400">Enroll in a course to start earning certificates.</p>
        </div>
      ) : (
        shown.map((enrollment) => (
          <CourseCertificate
            key={enrollment.id}
            enrollment={enrollment}
            certificate={certificates.find((c) => c.enrollmentId === enrollment.id) || null}
            onChanged={load}
          />
        ))
      )}
    </div>
  );
}
