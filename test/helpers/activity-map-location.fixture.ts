// Explicit WGS84 test fixtures. Tests for absent, invalid and historical points supply their own payloads.
export const activityMapPoint = { locationLongitude: 114.0612, locationLatitude: 22.5461 } as const;
export const sessionMapPoint = { longitude: 114.0612, latitude: 22.5461 } as const;
export function primaryMapPlace(addressText: string) {
  return [
    {
      roleCode: 'primary' as const,
      visibilityCode: 'staff' as const,
      inline: {
        name: addressText,
        addressText,
        checkInEligible: false,
        coordinate: { ...sessionMapPoint, coordinateSystemCode: 'wgs84' as const },
      },
    },
  ];
}
