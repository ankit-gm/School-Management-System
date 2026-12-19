export const RESOURCES = {
  SCHOOL_SETTINGS: 'school_settings',
  USERS: 'users',
  ROLES_PERMISSIONS: 'roles_permissions',
  ACADEMIC_SETUP: 'academic_setup',
  TIMETABLE: 'timetable',
  ADMISSIONS: 'admissions',
  STUDENTS: 'students',
  STUDENTS_SENSITIVE: 'students_sensitive',
  STAFF: 'staff',
  ATTENDANCE: 'attendance',
  ASSIGNMENTS: 'assignments',
  EXAMS: 'exams',
  GRADES: 'grades',
  FEE_STRUCTURES: 'fee_structures',
  INVOICES_PAYMENTS: 'invoices_payments',
  LIBRARY_CATALOG: 'library_catalog',
  LIBRARY_CIRCULATION: 'library_circulation',
  ANNOUNCEMENTS: 'announcements',
  REPORTS_ANALYTICS: 'reports_analytics',
  AUDIT_LOGS: 'audit_logs',
  PRIVACY_DSAR: 'privacy_dsar',
  CONTENT: 'content',
  PUBLIC_INBOX: 'public_inbox',
} as const;

export type Resource = (typeof RESOURCES)[keyof typeof RESOURCES];

export const ACTIONS = {
  CREATE: 'create',
  READ: 'read',
  UPDATE: 'update',
  DELETE: 'delete',
  EXPORT: 'export',
  PUBLISH: 'publish',
  MANAGE: 'manage',
  APPROVE: 'approve',
} as const;

export type Action = (typeof ACTIONS)[keyof typeof ACTIONS];

export const SCOPES = {
  ALL: 'ALL',
  OWN_CLASSES: 'OWN_CLASSES',
  OWN_CHILDREN: 'OWN_CHILDREN',
  OWN: 'OWN',
} as const;

export type Scope = (typeof SCOPES)[keyof typeof SCOPES];

export const ROLE_CODES = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  PRINCIPAL: 'PRINCIPAL',
  ACADEMIC_COORDINATOR: 'ACADEMIC_COORDINATOR',
  TEACHER: 'TEACHER',
  ACCOUNTANT: 'ACCOUNTANT',
  ADMISSIONS: 'ADMISSIONS',
  LIBRARIAN: 'LIBRARIAN',
  PARENT: 'PARENT',
  STUDENT: 'STUDENT',
  CONTENT_EDITOR: 'CONTENT_EDITOR',
} as const;

export type RoleCode = (typeof ROLE_CODES)[keyof typeof ROLE_CODES];

export const MFA_REQUIRED_ROLES: readonly RoleCode[] = [
  ROLE_CODES.SUPER_ADMIN,
  ROLE_CODES.PRINCIPAL,
  ROLE_CODES.ACCOUNTANT,
  ROLE_CODES.CONTENT_EDITOR,
];

export const HIGH_SENSITIVITY_RESOURCES: readonly Resource[] = [
  RESOURCES.STUDENTS_SENSITIVE,
  RESOURCES.GRADES,
];

export interface PermissionGrant {
  resource: Resource;
  action: Action;
  scope: Scope;
}

export const SUPER_ADMIN_IMMUTABLE_GRANTS: readonly PermissionGrant[] = [
  { resource: RESOURCES.ROLES_PERMISSIONS, action: ACTIONS.READ, scope: SCOPES.ALL },
  { resource: RESOURCES.ROLES_PERMISSIONS, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
  { resource: RESOURCES.USERS, action: ACTIONS.READ, scope: SCOPES.ALL },
  { resource: RESOURCES.USERS, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
  { resource: RESOURCES.SCHOOL_SETTINGS, action: ACTIONS.READ, scope: SCOPES.ALL },
  { resource: RESOURCES.SCHOOL_SETTINGS, action: ACTIONS.MANAGE, scope: SCOPES.ALL },
];

export interface RoleSeedDefinition {
  code: RoleCode;
  name: string;
  description: string;
  mfaRequired: boolean;
  isSystem: boolean;
  grants: PermissionGrant[];
}

const allActions = (resource: Resource, actions: Action[], scope: Scope = SCOPES.ALL): PermissionGrant[] =>
  actions.map((action) => ({ resource, action, scope }));

export const DEFAULT_ROLE_DEFINITIONS: RoleSeedDefinition[] = [
  {
    code: ROLE_CODES.SUPER_ADMIN,
    name: 'Super Admin',
    description:
      'System, user, and role administrator. Restricted from grades and sensitive student records unless explicitly granted and audit-logged.',
    mfaRequired: true,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.SCHOOL_SETTINGS, ['create', 'read', 'update', 'manage']),
      ...allActions(RESOURCES.USERS, ['create', 'read', 'update', 'delete', 'manage']),
      ...allActions(RESOURCES.ROLES_PERMISSIONS, ['create', 'read', 'update', 'delete', 'manage']),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['read']),
      ...allActions(RESOURCES.STUDENTS, ['read']),
      ...allActions(RESOURCES.STAFF, ['create', 'read', 'update', 'delete', 'export']),
      ...allActions(RESOURCES.ANNOUNCEMENTS, ['create', 'read', 'update', 'delete', 'manage', 'approve']),
      ...allActions(RESOURCES.REPORTS_ANALYTICS, ['read', 'export']),
      ...allActions(RESOURCES.AUDIT_LOGS, ['read', 'export']),
      ...allActions(RESOURCES.PRIVACY_DSAR, ['create', 'read', 'manage']),
      ...allActions(RESOURCES.CONTENT, ['create', 'read', 'update', 'publish', 'delete', 'manage']),
      ...allActions(RESOURCES.PUBLIC_INBOX, ['read', 'manage']),
    ],
  },
  {
    code: ROLE_CODES.PRINCIPAL,
    name: 'Principal / Administrator',
    description: 'School-wide academic and operational leadership.',
    mfaRequired: true,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.SCHOOL_SETTINGS, ['read', 'update']),
      ...allActions(RESOURCES.USERS, ['read', 'update']),
      ...allActions(RESOURCES.ROLES_PERMISSIONS, ['read']),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['create', 'read', 'update', 'delete', 'manage']),
      ...allActions(RESOURCES.TIMETABLE, ['create', 'read', 'update', 'delete', 'manage']),
      ...allActions(RESOURCES.ADMISSIONS, ['read', 'update', 'manage', 'approve']),
      ...allActions(RESOURCES.STUDENTS, ['create', 'read', 'update', 'delete', 'export', 'manage']),
      ...allActions(RESOURCES.STUDENTS_SENSITIVE, ['read', 'update']),
      ...allActions(RESOURCES.STAFF, ['create', 'read', 'update', 'export']),
      ...allActions(RESOURCES.ATTENDANCE, ['read', 'update', 'export']),
      ...allActions(RESOURCES.ASSIGNMENTS, ['read']),
      ...allActions(RESOURCES.EXAMS, ['create', 'read', 'update', 'manage']),
      ...allActions(RESOURCES.GRADES, ['read', 'update', 'export', 'manage']),
      ...allActions(RESOURCES.FEE_STRUCTURES, ['read', 'update']),
      ...allActions(RESOURCES.INVOICES_PAYMENTS, ['read', 'export', 'approve']),
      ...allActions(RESOURCES.LIBRARY_CATALOG, ['read']),
      ...allActions(RESOURCES.LIBRARY_CIRCULATION, ['read']),
      ...allActions(RESOURCES.ANNOUNCEMENTS, ['create', 'read', 'update', 'delete', 'manage', 'approve']),
      ...allActions(RESOURCES.REPORTS_ANALYTICS, ['read', 'export']),
      ...allActions(RESOURCES.AUDIT_LOGS, ['read']),
      ...allActions(RESOURCES.PRIVACY_DSAR, ['read', 'manage']),
      ...allActions(RESOURCES.CONTENT, ['create', 'read', 'update', 'publish', 'delete', 'manage']),
      ...allActions(RESOURCES.PUBLIC_INBOX, ['read', 'update', 'delete', 'manage']),
    ],
  },
  {
    code: ROLE_CODES.ACADEMIC_COORDINATOR,
    name: 'Academic Coordinator',
    description: 'Manages timetable, curriculum, academic calendar, and exams.',
    mfaRequired: false,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.SCHOOL_SETTINGS, ['read']),
      ...allActions(RESOURCES.USERS, ['read']),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['create', 'read', 'update', 'manage']),
      ...allActions(RESOURCES.TIMETABLE, ['create', 'read', 'update', 'delete', 'manage']),
      ...allActions(RESOURCES.ADMISSIONS, ['read']),
      ...allActions(RESOURCES.STUDENTS, ['read', 'update']),
      ...allActions(RESOURCES.STAFF, ['read']),
      ...allActions(RESOURCES.ATTENDANCE, ['read', 'export']),
      ...allActions(RESOURCES.ASSIGNMENTS, ['read', 'update']),
      ...allActions(RESOURCES.EXAMS, ['create', 'read', 'update', 'delete', 'manage']),
      ...allActions(RESOURCES.GRADES, ['read', 'update', 'export', 'manage']),
      ...allActions(RESOURCES.LIBRARY_CATALOG, ['read']),
      ...allActions(RESOURCES.ANNOUNCEMENTS, ['create', 'read', 'update']),
      ...allActions(RESOURCES.REPORTS_ANALYTICS, ['read', 'export']),
    ],
  },
  {
    code: ROLE_CODES.TEACHER,
    name: 'Teacher',
    description: 'Manages attendance, marks, and remarks for assigned classes; reads student healthAlert.',
    mfaRequired: false,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.SCHOOL_SETTINGS, ['read']),
      ...allActions(RESOURCES.USERS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['read']),
      ...allActions(RESOURCES.TIMETABLE, ['read']),
      ...allActions(RESOURCES.STUDENTS, ['read'], SCOPES.OWN_CLASSES),
      ...allActions(RESOURCES.STAFF, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ATTENDANCE, ['create', 'read', 'update'], SCOPES.OWN_CLASSES),
      ...allActions(RESOURCES.ASSIGNMENTS, ['create', 'read', 'update', 'delete'], SCOPES.OWN_CLASSES),
      ...allActions(RESOURCES.EXAMS, ['read']),
      ...allActions(RESOURCES.GRADES, ['create', 'read', 'update'], SCOPES.OWN_CLASSES),
      ...allActions(RESOURCES.LIBRARY_CATALOG, ['read']),
      ...allActions(RESOURCES.LIBRARY_CIRCULATION, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ANNOUNCEMENTS, ['create', 'read'], SCOPES.OWN_CLASSES),
      ...allActions(RESOURCES.REPORTS_ANALYTICS, ['read'], SCOPES.OWN_CLASSES),
      ...allActions(RESOURCES.PRIVACY_DSAR, ['create', 'read'], SCOPES.OWN),
    ],
  },
  {
    code: ROLE_CODES.ACCOUNTANT,
    name: 'Accountant',
    description: 'Manages fee structures, invoicing, Razorpay reconciliation, payments, and receipts.',
    mfaRequired: true,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.SCHOOL_SETTINGS, ['read']),
      ...allActions(RESOURCES.USERS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['read']),
      ...allActions(RESOURCES.ADMISSIONS, ['read']),
      ...allActions(RESOURCES.STUDENTS, ['read']),
      ...allActions(RESOURCES.STAFF, ['read']),
      ...allActions(RESOURCES.FEE_STRUCTURES, ['create', 'read', 'update', 'delete']),
      ...allActions(RESOURCES.INVOICES_PAYMENTS, ['create', 'read', 'update', 'delete', 'export', 'manage', 'approve']),
      ...allActions(RESOURCES.LIBRARY_CIRCULATION, ['read']),
      ...allActions(RESOURCES.ANNOUNCEMENTS, ['create', 'read']),
      ...allActions(RESOURCES.REPORTS_ANALYTICS, ['read', 'export']),
      ...allActions(RESOURCES.PRIVACY_DSAR, ['create', 'read'], SCOPES.OWN),
    ],
  },
  {
    code: ROLE_CODES.ADMISSIONS,
    name: 'Admissions / Front Office',
    description: 'Handles enquiries, applications, and student onboarding with parental consent.',
    mfaRequired: false,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.SCHOOL_SETTINGS, ['read']),
      ...allActions(RESOURCES.USERS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['read']),
      ...allActions(RESOURCES.TIMETABLE, ['read']),
      ...allActions(RESOURCES.ADMISSIONS, ['create', 'read', 'update', 'manage']),
      ...allActions(RESOURCES.STUDENTS, ['create', 'read', 'update']),
      ...allActions(RESOURCES.STUDENTS_SENSITIVE, ['create', 'read', 'update']),
      ...allActions(RESOURCES.FEE_STRUCTURES, ['read']),
      ...allActions(RESOURCES.INVOICES_PAYMENTS, ['read']),
      ...allActions(RESOURCES.ANNOUNCEMENTS, ['create', 'read']),
      ...allActions(RESOURCES.REPORTS_ANALYTICS, ['read', 'export']),
      ...allActions(RESOURCES.PRIVACY_DSAR, ['create', 'read'], SCOPES.OWN),
      ...allActions(RESOURCES.PUBLIC_INBOX, ['read', 'update']),
    ],
  },
  {
    code: ROLE_CODES.LIBRARIAN,
    name: 'Librarian',
    description: 'Manages library catalog, book copies, issue/return circulation, and fines.',
    mfaRequired: false,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.SCHOOL_SETTINGS, ['read']),
      ...allActions(RESOURCES.USERS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['read']),
      ...allActions(RESOURCES.STUDENTS, ['read']),
      ...allActions(RESOURCES.STAFF, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.LIBRARY_CATALOG, ['create', 'read', 'update', 'delete']),
      ...allActions(RESOURCES.LIBRARY_CIRCULATION, ['create', 'read', 'update', 'manage']),
      ...allActions(RESOURCES.ANNOUNCEMENTS, ['create', 'read']),
      ...allActions(RESOURCES.REPORTS_ANALYTICS, ['read', 'export']),
      ...allActions(RESOURCES.PRIVACY_DSAR, ['create', 'read'], SCOPES.OWN),
    ],
  },
  {
    code: ROLE_CODES.PARENT,
    name: 'Parent',
    description: 'Views linked children attendance, published grades, notices, and pays fees.',
    mfaRequired: false,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.USERS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.TIMETABLE, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.STUDENTS, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.STUDENTS_SENSITIVE, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.ATTENDANCE, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.ASSIGNMENTS, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.EXAMS, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.GRADES, ['read', 'export'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.FEE_STRUCTURES, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.INVOICES_PAYMENTS, ['create', 'read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.LIBRARY_CATALOG, ['read']),
      ...allActions(RESOURCES.LIBRARY_CIRCULATION, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.ANNOUNCEMENTS, ['read'], SCOPES.OWN_CHILDREN),
      ...allActions(RESOURCES.PRIVACY_DSAR, ['create', 'read'], SCOPES.OWN_CHILDREN),
    ],
  },
  {
    code: ROLE_CODES.STUDENT,
    name: 'Student',
    description: 'Views own timetable, attendance, assignments, published grades, and notices.',
    mfaRequired: false,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.USERS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.TIMETABLE, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.STUDENTS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.STUDENTS_SENSITIVE, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ATTENDANCE, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ASSIGNMENTS, ['read', 'update'], SCOPES.OWN),
      ...allActions(RESOURCES.EXAMS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.GRADES, ['read', 'export'], SCOPES.OWN),
      ...allActions(RESOURCES.FEE_STRUCTURES, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.INVOICES_PAYMENTS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.LIBRARY_CATALOG, ['read']),
      ...allActions(RESOURCES.LIBRARY_CIRCULATION, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ANNOUNCEMENTS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.PRIVACY_DSAR, ['create', 'read'], SCOPES.OWN),
    ],
  },
  {
    code: ROLE_CODES.CONTENT_EDITOR,
    name: 'Content Editor',
    description: 'Drafts and submits bilingual public website content and media for review (cannot self-publish or access student/HR/inbox PII).',
    mfaRequired: true,
    isSystem: true,
    grants: [
      ...allActions(RESOURCES.SCHOOL_SETTINGS, ['read']),
      ...allActions(RESOURCES.USERS, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.ACADEMIC_SETUP, ['read']),
      ...allActions(RESOURCES.STAFF, ['read'], SCOPES.OWN),
      ...allActions(RESOURCES.CONTENT, ['create', 'read', 'update']),
      ...allActions(RESOURCES.PRIVACY_DSAR, ['create', 'read'], SCOPES.OWN),
    ],
  },
];
