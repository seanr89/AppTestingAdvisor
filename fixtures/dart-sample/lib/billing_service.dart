class BillingService {
  double applyDiscount(double amount, String? couponCode) {
    if (amount < 0) {
      throw ArgumentError('Amount cannot be negative');
    }
    if (couponCode == 'SAVE20') {
      return amount * 0.8;
    }
    return amount;
  }

  Future<String> chargeCard(String cardToken) async {
    try {
      if (cardToken.isEmpty) {
        throw StateError('Card token is required');
      }
      return 'charged:$cardToken';
    } on StateError catch (e) {
      throw Exception('Payment declined: $e');
    }
  }
}
