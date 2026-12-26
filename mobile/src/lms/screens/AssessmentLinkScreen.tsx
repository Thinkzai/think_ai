import { useCallback } from 'react';
import { Text } from 'react-native';
import { AppButton } from '@/components/common/AppButton';
import { getSession } from '@/api/session';
import type { ScreenProps } from '@/navigation/types';
import { lmsApi } from '../api';
import type { PlayerData } from '../types';
import { useLms } from '../LmsProvider';
import { useLmsResource } from '../useLmsResource';
import { Card, LoadState, Message, Screen, useLmsStyles } from '../ui';

/** Resolve an assessment link against the signed-in learner's accessible courses. */
export async function resolveAssessmentCourses(assessmentId: number, token: string | null) {
  if (!token) throw new Error('Sign in to open this assessment.');
  const enrollments = await lmsApi.enrollments();
  const courses = [...new Set(enrollments.filter(row => row.courseAccess).map(row => row.batch.course.id))];
  const players = await Promise.all(courses.map(id => lmsApi.player(id)));
  if (getSession().token !== token) throw new Error('Your account changed. Reopen this link.');
  const matches = players.filter(player => player.course.modules.some(module =>
    module.assessments.some(assessment => assessment.id === assessmentId && assessment.status === 'ACTIVE')));
  return { token, assessmentId, matches };
}

export function AssessmentDestinations({ matches, assessmentId, navigation }: {
  matches: PlayerData[]; assessmentId: number; navigation: ScreenProps<'AssessmentLink'>['navigation'];
}) {
  const styles = useLmsStyles();
  return <>{matches.map(player => <Card key={`${player.course.id}:${player.enrollmentId}`}>
    <Text style={styles.heading}>{player.course.title}</Text>
    <AppButton title="Open assessment" onPress={() => navigation.replace('AssessmentTaking', {
      assessmentId, enrollmentId: player.enrollmentId,
    })} />
  </Card>)}</>;
}

export function AssessmentLinkScreen({ route, navigation }: ScreenProps<'AssessmentLink'>) {
  const { session } = useLms();
  const assessmentId = route.params.assessmentId;
  const fetchMatches = useCallback(() => resolveAssessmentCourses(assessmentId, session.token), [assessmentId, session.token]);
  const resource = useLmsResource(fetchMatches);
  const matches = resource.data?.token === session.token && resource.data?.assessmentId === assessmentId ? resource.data.matches : undefined;
  return <Screen title="Open assessment">
    <LoadState {...resource} retry={resource.refresh} />
    {!resource.loading && !resource.error && matches?.length === 0 ?
      <Message text="This assessment is not available in your active courses." /> : null}
    {!resource.loading && !resource.error && matches ? <AssessmentDestinations matches={matches} assessmentId={assessmentId} navigation={navigation} /> : null}
  </Screen>;
}
