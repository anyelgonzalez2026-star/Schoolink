const CATEGORIES = [
  { category: "Classroom Management", topics: ["Classroom Setup","Roster Management","Enrollment And Invitations","Classroom Spaces","Classroom Resources","Discussion Management","Group Management","Participation Tracking","Classroom Routines","Classroom Settings"] },
  { category: "Assignments and Homework", topics: ["Assignment Creation","Instructions And Resources","Submission Workflows","Deadline Management","Rubrics And Grading","Feedback And Revisions","Group Assignments","Late Work Handling","Assignment Templates","Assignment Reporting"] },
  { category: "AI Agents and Automation", topics: ["Agent Profiles","Agent Instructions","Tool Permissions","Task Planning","Multi-Agent Coordination","Human Approval Workflows","Agent Memory Controls","Agent Marketplace","Agent Safety And Auditing","Local Model Management"] },
  { category: "Student Learning", topics: ["Learning Paths","Lesson Experiences","Practice Activities","Skill Mastery","Personal Learning Goals","Learning Recommendations","Independent Study","Collaborative Learning","Learning Resources","Student Reflection"] },
  { category: "Teacher Tools", topics: ["Lesson Planning","Teaching Materials","Classroom Preparation","Differentiated Instruction","Teacher Workspace","Feedback Tools","Teacher Collaboration","Teaching Templates","Workload Organization","Teacher Reporting"] },
  { category: "Parent Communication", topics: ["Parent Accounts","Verified Family Links","Teacher Communication","School Announcements","Family Updates","Translation And Accessibility","Conference Coordination","Message Preferences","Family Engagement","Communication Records"] },
  { category: "School Administration", topics: ["School Profile","Staff Directory","Role Administration","School Policies","School-Wide Settings","Resource Administration","School Operations","Approvals And Requests","School Reporting","Administrative Audit"] },
  { category: "Documents and Productivity", topics: ["Document Editing","Presentation Editing","Design Studio","Collaboration","Templates And Assets","Comments And Review","Version Management","Import And Export","Productivity Organization","Document Permissions"] },
  { category: "Assessments and Testing", topics: ["Assessment Authoring","Question Banks","Test Delivery","Practice Tests","Diagnostic Assessments","Grading Workflows","Accommodations","Assessment Security","Results Review","Assessment Analytics"] },
  { category: "Learning Games", topics: ["Quiz Games","Multiplayer Sessions","Classroom Competitions","Puzzle Activities","Subject Game Libraries","Teacher Game Creation","Game Accessibility","Game Moderation","Game Progress","Game Reporting"] },
  { category: "Flashcards and Quizzes", topics: ["Flashcard Sets","Card Authoring","Spaced Repetition","Quiz Generation","Question Formats","Study Sessions","Mistake Review","Shared Study Libraries","Study Goals","Study Analytics"] },
  { category: "Video Meetings", topics: ["Meeting Scheduling","Virtual Classrooms","Participant Controls","Audio And Video Settings","Screen Sharing","Captions And Accessibility","Breakout Spaces","Meeting Chat","Attendance And Notes","Meeting Safety"] },
  { category: "Cloud Storage", topics: ["File Upload","Folder Organization","Sharing And Access","File Preview","Version History","Storage Quotas","Offline Access","File Search","Retention And Recovery","Storage Administration"] },
  { category: "Analytics and Reporting", topics: ["Student Progress Reports","Classroom Analytics","School Dashboards","District Analytics","Attendance Reporting","Assessment Analysis","Engagement Reporting","Trend Analysis","Data Exports","Report Scheduling"] },
  { category: "Accessibility", topics: ["Screen Reader Support","Keyboard Navigation","Text Presentation","Captions And Transcripts","Language Support","Reading Assistance","Speech Input","Focus And Cognitive Supports","Accessible Assessments","Accommodation Management"] },
  { category: "Notifications", topics: ["Notification Center","Notification Categories","Delivery Channels","Push Delivery","Email Delivery","Reminders And Schedules","Quiet Hours And Preferences","Priority And Emergency Alerts","Notification Actions","Delivery Monitoring"] },
  { category: "Security and Privacy", topics: ["Authentication","School Membership Verification","Role-Based Permissions","Data Isolation","Audit Logging","Account Recovery","Privacy Controls","Secure File Access","Session Management","Data Governance"] },
  { category: "Integrations", topics: ["Google Integrations","Microsoft-Compatible Exchange","Calendar Integrations","Cloud File Integrations","Design Integrations","Developer Integrations","Webhook Management","Integration Permissions","Sync Monitoring","Integration Administration"] },
  { category: "Scheduling and Calendars", topics: ["Personal Calendars","Class Schedules","School Calendars","Academic Calendars","Event Management","Meeting Coordination","Deadline Planning","Time Zone Handling","Recurring Schedules","Calendar Sharing"] },
  { category: "Customization and Marketplace", topics: ["Workspace Customization","Role Dashboards","School Branding","Themes And Layout","Public Marketplace","Private School Libraries","Inter-School Sharing","Extension Approvals","Custom Workflows","Marketplace Governance"] },
] as const;

const VERBS = [
  { verb: "Create", make: (t: string) => `Provide a guided way to create and configure ${t} items, with sensible defaults and validation.` },
  { verb: "Edit", make: (t: string) => `Allow authorized users to update ${t} details while preserving change history where appropriate.` },
  { verb: "View", make: (t: string) => `Present ${t} information in a clear, searchable view tailored to the user's role and permissions.` },
  { verb: "Search", make: (t: string) => `Support keyword and filtered search across ${t}, respecting school and classroom access boundaries.` },
  { verb: "Organize", make: (t: string) => `Let users group, sort, label, favorite, or otherwise organize ${t} for faster retrieval.` },
  { verb: "Share", make: (t: string) => `Support controlled sharing of ${t} with explicitly authorized people or groups.` },
  { verb: "Notify", make: (t: string) => `Generate relevant alerts for important ${t} events, with user preferences and delivery controls.` },
  { verb: "Review", make: (t: string) => `Provide review, confirmation, or approval steps for consequential changes to ${t}.` },
  { verb: "History", make: (t: string) => `Keep an appropriate activity or version history for ${t}, including who changed what and when.` },
  { verb: "Report", make: (t: string) => `Offer useful summaries and exportable reports about ${t}, with privacy-aware aggregation.` },
] as const;

export type RegistryEntry = {
  id: string;
  category: string;
  topic: string;
  verb: string;
  title: string;
  description: string;
  roles: string;
  status: "Planned" | "In Development" | "Implemented" | "Tested" | "Passed" | "Blocked";
};

export function buildRegistry(): RegistryEntry[] {
  const out: RegistryEntry[] = [];
  let n = 1;
  for (const cat of CATEGORIES) {
    for (const topic of cat.topics) {
      const lower = topic.toLowerCase();
      for (const v of VERBS) {
        out.push({
          id: `SK-${String(n).padStart(4, "0")}`,
          category: cat.category,
          topic,
          verb: v.verb,
          title: `${v.verb} ${topic}`,
          description: v.make(lower),
          roles: "Role-dependent",
          status: "Planned",
        });
        n++;
      }
    }
  }
  return out;
}

export { CATEGORIES, VERBS };
