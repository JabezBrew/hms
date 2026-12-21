import { describe, expect, it } from 'vitest';
import { buildRegistrationPayload, rustStaffFormSchema, staffFormSchema, staffStepDefsForRole } from '../staffForm.utils';

const baseFormValues = {
  email: 'staff@example.com',
  first_name: 'Ada',
  last_name: 'Lovelace',
  phone_number: '+1234567890',
  date_of_birth: new Date('1990-01-10'),
  user_type: 'billing',
  department: 'Finance',
  position: 'Billing Clerk',
  hire_date: new Date('2020-06-15'),
  license_number: '',
  specialization: '',
  qualification: '',
  address_line1: '123 Main St',
  address_line2: '',
  city: 'Accra',
  state: 'Greater Accra',
  postal_code: '10001',
  country: 'Ghana',
};

describe('staffFormSchema', () => {
  it('allows Rust registration without personal details the API cannot save', () => {
    const values = { ...baseFormValues, date_of_birth: undefined };

    expect(rustStaffFormSchema.safeParse(values).success).toBe(true);
    expect(staffFormSchema.safeParse(values).success).toBe(false);
    expect(staffStepDefsForRole('billing', false).map((step) => step.key)).toEqual(['identity', 'employment', 'review']);
    const payload = buildRegistrationPayload(values, { includePersonalDetails: false });
    expect(payload).not.toHaveProperty('date_of_birth');
    expect(payload).not.toHaveProperty('phone_number');
    expect(payload).not.toHaveProperty('address_line1');
    expect(payload).toMatchObject({ email: baseFormValues.email, hire_date: '2020-06-15' });
  });

  it.each(['doctor', 'nurse', 'receptionist', 'lab_technician', 'pharmacist', 'store_keeper', 'billing', 'admin'])(
    'preserves the %s workspace without sending a legacy role',
    (role) => {
      const form = { ...baseFormValues, user_type: role };
      if (role === 'doctor' || role === 'nurse') {
        expect(rustStaffFormSchema.safeParse(form).success).toBe(false);
        Object.assign(form, { license_number: 'LIC-001', specialization: 'General', qualification: 'Clinical' });
      }
      const payload = buildRegistrationPayload(rustStaffFormSchema.parse(form), { includePersonalDetails: false });
      expect(payload.workspace_role).toBe(role);
      expect(payload).not.toHaveProperty('user_type');
    },
  );

  it('leaves automatic workspace assignment to the server and keeps Django choices separate', () => {
    const values = rustStaffFormSchema.parse({ ...baseFormValues, user_type: undefined });
    expect(values.user_type).toBe('automatic');
    expect(buildRegistrationPayload(values, { includePersonalDetails: false })).not.toHaveProperty('workspace_role');
    expect(staffFormSchema.safeParse(values).success).toBe(false);
    expect(buildRegistrationPayload(baseFormValues)).not.toHaveProperty('workspace_role');
  });

  it('requires practitioner credentials for doctor role', () => {
    const result = staffFormSchema.safeParse({
      ...baseFormValues,
      user_type: 'doctor',
      license_number: '',
      specialization: '',
      qualification: '',
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const errorPaths = result.error.issues.map((issue) => issue.path.join('.'));
      expect(errorPaths).toContain('license_number');
      expect(errorPaths).toContain('specialization');
      expect(errorPaths).toContain('qualification');
    }
  });

  it('rejects hire dates earlier than date of birth', () => {
    const result = staffFormSchema.safeParse({
      ...baseFormValues,
      hire_date: new Date('1980-05-01'),
    });

    expect(result.success).toBe(false);
    if (!result.success) {
      const hireDateErrors = result.error.issues.filter((issue) => issue.path.join('.') === 'hire_date');
      expect(hireDateErrors.length).toBeGreaterThan(0);
    }
  });
});

describe('buildRegistrationPayload', () => {
  it('omits practitioner fields for non-practitioner roles', () => {
    const payload = buildRegistrationPayload({
      ...baseFormValues,
      user_type: 'billing',
      employee_id: 'EMP-SHOULD-NOT-SEND',
      temporary_password: 'Temporary123!',
      temp_password: 'AliasTemporary123!',
      password: 'AliasPassword123!',
      license_number: 'LIC-001',
      specialization: 'General',
      qualification: 'BSc',
    });

    expect(payload).not.toHaveProperty('license_number');
    expect(payload).not.toHaveProperty('specialization');
    expect(payload).not.toHaveProperty('qualification');
    expect(payload).not.toHaveProperty('employee_id');
    expect(payload).not.toHaveProperty('temporary_password');
    expect(payload).not.toHaveProperty('temp_password');
    expect(payload).not.toHaveProperty('password');
    expect(payload.date_of_birth).toBe('1990-01-10');
    expect(payload.hire_date).toBe('2020-06-15');
  });

  it('includes practitioner fields for practitioner roles', () => {
    const payload = buildRegistrationPayload({
      ...baseFormValues,
      email: 'Doctor@Example.COM',
      user_type: 'doctor',
      license_number: '  MD-12345 ',
      specialization: '  Cardiology ',
      qualification: '  MBBS, MD  ',
    });

    expect(payload.email).toBe('doctor@example.com');
    expect(payload.license_number).toBe('MD-12345');
    expect(payload.specialization).toBe('Cardiology');
    expect(payload.qualification).toBe('MBBS, MD');
  });

  it('maps selected department IDs to department names when resolver is provided', () => {
    const payload = buildRegistrationPayload(
      {
        ...baseFormValues,
        department: 'department-unit-id',
      },
      {
        resolveDepartment: (value) => (value === 'department-unit-id' ? 'Finance' : value),
      }
    );

    expect(payload.department).toBe('Finance');
  });
});
