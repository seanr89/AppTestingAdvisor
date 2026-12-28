import 'package:dart_sample/billing_service.dart';
import 'package:test/test.dart';

void main() {
  test('returns original amount when no coupon is provided', () {
    final service = BillingService();
    expect(service.applyDiscount(100, null), equals(100));
  });
}
